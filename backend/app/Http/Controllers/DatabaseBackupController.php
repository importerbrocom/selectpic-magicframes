<?php

namespace App\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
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
}
