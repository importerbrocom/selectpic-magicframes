<?php

namespace App\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Log;
use Symfony\Component\HttpFoundation\BinaryFileResponse;

/**
 * Admin-only download of a consistent copy of the SQLite database.
 *
 * The copy is made with VACUUM INTO, so it is a clean snapshot even while
 * clients are selecting photos. It is written to private storage and deleted
 * after it is sent. The backup holds client selections and admin password
 * hashes, so the route is restricted to admin tokens.
 */
class DatabaseBackupController extends Controller
{
    public function download(Request $request): BinaryFileResponse|JsonResponse
    {
        if (config('database.default') !== 'sqlite') {
            return response()->json([
                'message' => 'Backups are only available for the SQLite database.',
            ], 501);
        }

        $dir = storage_path('app/private/backups');
        File::ensureDirectoryExists($dir, 0700);

        $name = 'magicframes-backup-'.now()->format('Ymd-His').'.sqlite';
        $path = $dir.DIRECTORY_SEPARATOR.$name;

        // The path is generated here, not taken from the request. Quotes are
        // escaped anyway, because VACUUM INTO takes a literal string.
        DB::connection()->getPdo()->exec(
            "VACUUM INTO '".str_replace("'", "''", $path)."'"
        );

        Log::info('Database backup downloaded', ['user_id' => $request->user()?->id]);

        return response()->download($path, $name)->deleteFileAfterSend(true);
    }

    /**
     * Replace the live database with an uploaded backup.
     *
     * The file is checked first (SQLite header, integrity, expected tables).
     * The current database is copied to a pre-import file before anything is
     * replaced, so a bad restore can be undone by hand.
     */
    public function import(Request $request): JsonResponse
    {
        if (config('database.default') !== 'sqlite') {
            return response()->json(['message' => 'Restore is only available for the SQLite database.'], 501);
        }

        $request->validate([
            'database' => ['required', 'file', 'max:51200'],
        ]);

        $tmp = $request->file('database')->getRealPath();

        if (file_get_contents($tmp, false, null, 0, 16) !== "SQLite format 3\0") {
            return response()->json(['message' => 'This file is not an SQLite database.'], 422);
        }

        try {
            $check = new \PDO('sqlite:'.$tmp);
            $check->setAttribute(\PDO::ATTR_ERRMODE, \PDO::ERRMODE_EXCEPTION);
            $integrity = $check->query('PRAGMA integrity_check')->fetchColumn();
            $tables = $check->query("SELECT name FROM sqlite_master WHERE type = 'table'")
                ->fetchAll(\PDO::FETCH_COLUMN);
        } catch (\Throwable) {
            return response()->json(['message' => 'The file could not be read as a database.'], 422);
        }
        $check = null;

        if ($integrity !== 'ok' || array_diff(['projects', 'image_selections', 'users'], $tables)) {
            return response()->json(['message' => 'This is not a Magic Frames database backup.'], 422);
        }

        $dbPath = config('database.connections.sqlite.database');
        $backupDir = storage_path('app/private/backups');
        File::ensureDirectoryExists($backupDir, 0700);

        // Keep the current database before replacing it.
        $safety = $backupDir.'/pre-import-'.now()->format('Ymd-His').'.sqlite';
        DB::connection()->getPdo()->exec(
            "VACUUM INTO '".str_replace("'", "''", $safety)."'"
        );

        // Copy next to the live file, then rename, so the swap is atomic.
        $staged = $dbPath.'.importing';
        DB::disconnect();
        if (! copy($tmp, $staged) || ! rename($staged, $dbPath)) {
            @unlink($staged);

            return response()->json(['message' => 'The database could not be replaced. Nothing was changed.'], 500);
        }
        DB::purge('sqlite');

        // Bring the restored schema up to date with this code.
        Artisan::call('migrate', ['--force' => true]);

        Log::warning('Database restored from backup', [
            'user_id' => $request->user()?->id,
            'safety_copy' => basename($safety),
        ]);

        return response()->json([
            'projects' => DB::table('projects')->count(),
            'selections' => DB::table('image_selections')->count(),
            'safety_copy' => basename($safety),
        ]);
    }
}
