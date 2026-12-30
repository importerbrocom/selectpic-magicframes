<?php

namespace App\Http\Controllers;

use App\Services\DrivePublicDownloader;
use App\Services\ZipStreamWriter;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Illuminate\Support\Facades\Log;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\StreamedResponse;
use Throwable;
use ZipArchive;

class PhotoDownloadController extends Controller
{
    /** Photos fetched at once, and the time budget per request in seconds. */
    private const GROUP = 2;
    private const BUDGET_SECONDS = 8;

    public function __construct(private DrivePublicDownloader $downloader)
    {
    }

    /**
     * Diagnostics for the download pipeline. Open in a browser to see exactly
     * why ZIP downloads fail (zip extension, temp-dir writability, limits, and
     * whether a single Drive file can actually be fetched from this server).
     *
     * Query: ?file_id=<a-public-drive-file-id> to test a real fetch.
     */
    public function diagnostics(Request $request): JsonResponse
    {
        $dir = storage_path('app/tmp');
        if (! is_dir($dir)) {
            @mkdir($dir, 0775, true);
        }

        $tmpWritable = false;
        $tmpError = null;
        try {
            $probe = tempnam($dir, 'mfdiag');
            if ($probe !== false) {
                $tmpWritable = @file_put_contents($probe, 'ok') !== false;
                @unlink($probe);
            }
        } catch (Throwable $e) {
            $tmpError = $e->getMessage();
        }

        $fetch = null;
        $fileId = $request->query('file_id');
        if (is_string($fileId) && $fileId !== '') {
            $part = @tempnam($dir, 'mffetch');
            try {
                $ok = $part !== false
                    && $this->downloader->downloadToFile($fileId, $part);
                $fetch = [
                    'file_id' => $fileId,
                    'ok' => (bool) $ok,
                    'bytes' => $ok && $part ? (int) @filesize($part) : 0,
                ];
            } catch (Throwable $e) {
                $fetch = ['file_id' => $fileId, 'ok' => false, 'error' => $e->getMessage()];
            } finally {
                if ($part !== false) {
                    @unlink($part);
                }
            }
        }

        // End-to-end ZIP test of two files (?zip_test=ID1,ID2). Reports which
        // step fails, so we can pinpoint a 500 without reading the log.
        $zipTest = null;
        $zipIds = $request->query('zip_test');
        if (is_string($zipIds) && $zipIds !== '') {
            $ids = array_filter(array_map('trim', explode(',', $zipIds)));
            $work = $dir . '/' . uniqid('mfdiagzip_', true);
            $zipPath = $dir . '/' . uniqid('mfdiagarc_', true) . '.zip';
            $steps = [];
            try {
                $steps['mkdir'] = @mkdir($work, 0775, true);
                $saved = 0;
                foreach (array_values($ids) as $i => $id) {
                    $p = $work . '/' . sprintf('%04d.jpg', $i);
                    if ($this->downloader->downloadToFile($id, $p)) {
                        $saved++;
                    }
                }
                $steps['files_saved'] = $saved;
                $steps['zip_system'] = $this->zipWithSystemBinary($work, $zipPath);
                if (! $steps['zip_system']) {
                    $steps['zip_archive'] = $this->zipWithArchive($work, $zipPath);
                }
                $steps['zip_exists'] = is_file($zipPath);
                $steps['zip_bytes'] = is_file($zipPath) ? (int) filesize($zipPath) : 0;
                $steps['disk_free_bytes'] = (int) @disk_free_space($dir);
            } catch (Throwable $e) {
                $steps['error'] = $e->getMessage();
            } finally {
                $this->rrmdir($work);
                @unlink($zipPath);
            }
            $zipTest = $steps;
        }

        return response()->json([
            'php_version' => PHP_VERSION,
            'zip_extension' => class_exists(ZipArchive::class),
            'tmp_dir' => $dir,
            'tmp_dir_exists' => is_dir($dir),
            'tmp_dir_writable' => $tmpWritable,
            'tmp_dir_error' => $tmpError,
            'memory_limit' => ini_get('memory_limit'),
            'max_execution_time' => ini_get('max_execution_time'),
            'allow_url_fopen' => (bool) ini_get('allow_url_fopen'),
            'curl_extension' => extension_loaded('curl'),
            'exec_enabled' => function_exists('exec'),
            'disk_free_bytes' => (int) @disk_free_space($dir),
            'fetch_test' => $fetch,
            'zip_test' => $zipTest,
        ]);
    }

    /**
     * Build a ZIP of the given Google Drive photos and return it.
     *
     * Request body:
     *   album   string   album/couple name (used for the zip filename)
     *   type    string   bride|groom|both|all (used for the zip filename)
     *   files   array    [{ file_id: string, file_name?: string }, ...]
     *
     * The files are PUBLIC Drive files; no Google credentials are required.
     * Returns 422 JSON if none of the files could be fetched.
     */
    public function zip(Request $request): BinaryFileResponse|JsonResponse
    {
        $data = $request->validate([
            'album' => ['nullable', 'string', 'max:255'],
            'type' => ['nullable', 'string', 'max:32'],
            'files' => ['required', 'array', 'min:1'],
            'files.*.file_id' => ['required', 'string', 'max:255'],
            'files.*.file_name' => ['nullable', 'string', 'max:255'],
        ]);

        try {
            DrivePublicDownloader::assertZipSupport();
        } catch (Throwable $e) {
            return response()->json(['message' => $e->getMessage()], 500);
        }

        // Large galleries take a while to fetch + zip; don't let PHP abort.
        @set_time_limit(0);
        @ini_set('memory_limit', '1024M');
        // Guard against a single request trying to zip an unbounded set.
        if (count($data['files']) > 400) {
            return response()->json([
                'message' => 'Too many photos in one download (max 400). '
                    . 'Please download this event in smaller batches.',
            ], 413);
        }

        $albumSlug = $this->slug($data['album'] ?? 'album');
        $typeSlug = $this->slug($data['type'] ?? 'selected');
        $zipName = "{$albumSlug}_{$typeSlug}_photos.zip";

        $base = storage_path('app/tmp');
        if (! is_dir($base)) {
            @mkdir($base, 0775, true);
        }

        $files = $data['files'];

        // Build the whole archive on disk first. Streaming it straight to the
        // browser left a cut-off ZIP (no central directory) whenever the
        // request was interrupted, and Windows and Mac report that as invalid.
        $zipPath = $base.'/zip_'.uniqid('', true).'.zip';
        $added = 0;
        $writer = null;

        try {
            $writer = new ZipStreamWriter($zipPath);
            $used = [];

            foreach ($files as $i => $f) {
                $part = $base.'/'.uniqid('mfpart_', true);
                try {
                    $ok = $this->downloader->downloadToFile($f['file_id'], $part);
                } catch (Throwable) {
                    $ok = false;
                }
                if (! $ok || ! is_file($part) || filesize($part) === 0) {
                    @unlink($part);
                    continue;
                }

                $rawName = $f['file_name'] ?? $f['file_id'];
                $name = $this->withExtensionFromFile($rawName, $part);
                $name = $this->uniqueName($name, $i, $used);

                $writer->addFile($name, $part);
                @unlink($part);
            }

            $added = $writer->count();
            $writer->finish();
            $writer->close();
            $writer = null;
        } catch (Throwable $e) {
            $writer?->close();
            @unlink($zipPath);
            Log::error('ZIP build failed: '.$e->getMessage());

            return response()->json([
                'message' => 'The download could not be built. Please try again, or download fewer photos at a time.',
            ], 500);
        }

        if ($added === 0) {
            @unlink($zipPath);

            return response()->json([
                'message' => 'None of these photos could be downloaded. Make sure the Drive folder is shared “Anyone with the link”.',
            ], 422);
        }

        // Confirm the archive opens and lists every photo before sending it.
        $check = new ZipArchive();
        $openCode = $check->open($zipPath);
        $valid = $openCode === true && $check->numFiles === $added;
        if ($openCode === true) {
            $check->close();
        }
        if (! $valid) {
            Log::error('ZIP verification failed', [
                'expected' => $added,
                'open_code' => $openCode,
                'size' => is_file($zipPath) ? filesize($zipPath) : null,
            ]);
            @unlink($zipPath);
            Log::error('ZIP verification failed', ['expected' => $added]);

            return response()->json([
                'message' => 'The download could not be verified. Please try again.',
            ], 500);
        }

        return response()->download($zipPath, $zipName, [
            'Content-Type' => 'application/zip',
            'Cache-Control' => 'no-store',
        ])->deleteFileAfterSend(true);
    }

    /**
     * Resumable ZIP, step 1: start a job. The archive is built across several
     * short requests (zipStep), so no single request runs long enough to be
     * cut off by the host's time limit.
     */
    public function zipStart(Request $request): JsonResponse
    {
        $data = $request->validate([
            'album' => ['nullable', 'string', 'max:255'],
            'type' => ['nullable', 'string', 'max:32'],
        ]);

        $this->cleanupJobs();
        $job = Str::random(40);
        $zipName = $this->slug($data['album'] ?? 'album').'_'.$this->slug($data['type'] ?? 'selected').'_photos.zip';

        file_put_contents($this->jobDir().'/'.$job.'.zip', '');
        $this->saveJob($job, [
            'zip_name' => $zipName,
            'offset' => 0,
            'records' => [],
            'seq' => 0,
            'used' => [],
            'status' => 'open',
            'expires' => now()->addHours(2)->timestamp,
        ]);

        return response()->json(['job' => $job]);
    }

    /** Resumable ZIP, step 2: add a small batch of photos to a job. */
    public function zipStep(Request $request): JsonResponse
    {
        $data = $request->validate([
            'job' => ['required', 'string', 'size:40'],
            'files' => ['required', 'array', 'min:1', 'max:20'],
            'files.*.file_id' => ['required', 'string', 'max:255'],
            'files.*.file_name' => ['nullable', 'string', 'max:255'],
        ]);

        $state = $this->loadJob($data['job']);
        if ($state === null || $state['status'] !== 'open') {
            return $this->jobError();
        }

        $zipPath = $this->jobDir().'/'.$data['job'].'.zip';
        $base = storage_path('app/tmp');
        if (! is_dir($base)) {
            @mkdir($base, 0775, true);
        }

        $writer = null;
        $processed = 0;
        try {
            $writer = new ZipStreamWriter($zipPath, $state);

            // Fetch in small groups and stop after a short time budget. A
            // request that runs past the host's limit is killed silently, so
            // the page sends the rest in the next request.
            $started = microtime(true);
            foreach (array_chunk($data['files'], self::GROUP) as $chunk) {
                if ($processed > 0 && (microtime(true) - $started) > self::BUDGET_SECONDS) {
                    break;
                }

                $targets = [];
                foreach ($chunk as $f) {
                    $targets[$f['file_id']] = $base.'/'.uniqid('mfpart_', true);
                }
                try {
                    $got = $this->downloader->downloadManyToFiles($targets);
                } catch (Throwable) {
                    $got = [];
                }

                foreach ($chunk as $f) {
                    $id = $f['file_id'];
                    $part = $targets[$id];
                    if (! isset($got[$id])) {
                        try {
                            $ok = $this->downloader->downloadToFile($id, $part);
                        } catch (Throwable) {
                            $ok = false;
                        }
                        if (! $ok || ! is_file($part) || filesize($part) === 0) {
                            @unlink($part);
                            continue;
                        }
                    }

                    $name = $this->withExtensionFromFile($f['file_name'] ?? $id, $part);
                    $name = $this->uniqueName($name, $state['seq'], $state['used']);
                    $writer->addFile($name, $part);
                    @unlink($part);
                    $state['seq']++;
                }
                $processed += count($chunk);
            }

            $state = array_merge($state, $writer->state());
            $writer->close();
            $writer = null;
        } catch (Throwable $e) {
            $writer?->close();
            Log::error('ZIP step failed: '.$e->getMessage());

            return response()->json([
                'message' => 'Some photos could not be added. Please try the download again.',
            ], 500);
        }

        $this->saveJob($data['job'], $state);

        return response()->json([
            'added' => count($state['records']),
            'processed' => $processed,
        ]);
    }

    /** Resumable ZIP, step 3: write the archive index and check the result. */
    public function zipFinish(Request $request): JsonResponse
    {
        $data = $request->validate([
            'job' => ['required', 'string', 'size:40'],
        ]);

        $state = $this->loadJob($data['job']);
        if ($state === null || $state['status'] !== 'open') {
            return $this->jobError();
        }

        $zipPath = $this->jobDir().'/'.$data['job'].'.zip';
        $writer = new ZipStreamWriter($zipPath, $state);
        $added = $writer->count();
        if ($added === 0) {
            $writer->close();
            $this->deleteJob($data['job']);

            return response()->json([
                'message' => 'None of these photos could be downloaded. Make sure the Drive folder is shared “Anyone with the link”.',
            ], 422);
        }
        $writer->finish();
        $writer->close();

        $check = new ZipArchive();
        $openCode = $check->open($zipPath);
        $valid = $openCode === true && $check->numFiles === $added;
        if ($openCode === true) {
            $check->close();
        }
        if (! $valid) {
            Log::error('ZIP verification failed', [
                'expected' => $added,
                'open_code' => $openCode,
                'size' => is_file($zipPath) ? filesize($zipPath) : null,
            ]);
            $this->deleteJob($data['job']);
            Log::error('ZIP verification failed', ['expected' => $added]);

            return response()->json([
                'message' => 'The download could not be verified. Please try again.',
            ], 500);
        }

        $state['status'] = 'ready';
        $this->saveJob($data['job'], $state);

        return response()->json(['total' => $added]);
    }

    /**
     * Resumable ZIP, step 4: send the finished archive. The job id is a random
     * 40-character value that expires, and the file can be downloaded once.
     */
    public function zipDownload(string $job): BinaryFileResponse|JsonResponse
    {
        if (! preg_match('/^[A-Za-z0-9]{40}$/', $job)) {
            abort(404);
        }
        $state = $this->loadJob($job);
        if ($state === null || $state['status'] !== 'ready') {
            return $this->jobError();
        }

        $state['status'] = 'downloaded';
        $this->saveJob($job, $state);

        return response()->download(
            $this->jobDir().'/'.$job.'.zip',
            $state['zip_name'],
            ['Content-Type' => 'application/zip', 'Cache-Control' => 'no-store'],
        )->deleteFileAfterSend(true);
    }

    private function jobDir(): string
    {
        $dir = storage_path('app/tmp/zipjobs');
        if (! is_dir($dir)) {
            @mkdir($dir, 0700, true);
        }

        return $dir;
    }

    private function jobFile(string $job): string
    {
        return $this->jobDir().'/'.$job.'.json';
    }

    /** @return array<string, mixed>|null */
    private function loadJob(string $job): ?array
    {
        $file = $this->jobFile($job);
        if (! is_file($file)) {
            return null;
        }
        $state = json_decode((string) file_get_contents($file), true);
        if (! is_array($state) || ($state['expires'] ?? 0) < now()->timestamp) {
            $this->deleteJob($job);

            return null;
        }

        return $state;
    }

    /** @param array<string, mixed> $state */
    private function saveJob(string $job, array $state): void
    {
        file_put_contents($this->jobFile($job), json_encode($state), LOCK_EX);
    }

    private function deleteJob(string $job): void
    {
        @unlink($this->jobDir().'/'.$job.'.zip');
        @unlink($this->jobFile($job));
    }

    /** Remove expired or abandoned jobs so temporary files don't pile up. */
    private function cleanupJobs(): void
    {
        foreach (glob($this->jobDir().'/*.json') ?: [] as $file) {
            $job = basename($file, '.json');
            $state = json_decode((string) file_get_contents($file), true);
            if (! is_array($state) || ($state['expires'] ?? 0) < now()->timestamp) {
                $this->deleteJob($job);
            }
        }
    }

    private function jobError(): JsonResponse
    {
        return response()->json([
            'message' => 'This download expired or was not found. Please start it again.',
        ], 410);
    }

    /**
     * Zip a folder with the system `zip` binary. Returns false if `zip` isn't
     * available or the command fails. Uses almost no PHP memory.
     */
    private function zipWithSystemBinary(string $folder, string $zipPath): bool
    {
        if (! function_exists('exec')) {
            return false;
        }
        // Is there a `zip` on PATH?
        @exec('command -v zip 2>/dev/null', $which, $code);
        if ($code !== 0 || empty($which)) {
            return false;
        }
        $cmd = 'cd ' . escapeshellarg($folder)
            . ' && zip -q -0 -r ' . escapeshellarg($zipPath) . ' .';
        @exec($cmd, $out, $status);

        return $status === 0 && is_file($zipPath) && filesize($zipPath) > 0;
    }

    /**
     * Fallback: build the zip with ZipArchive, flushing to disk every few
     * files (close + reopen) so memory doesn't grow with the gallery size.
     */
    private function zipWithArchive(string $folder, string $zipPath): bool
    {
        $files = array_values(array_filter(
            scandir($folder) ?: [],
            fn ($n) => $n !== '.' && $n !== '..',
        ));
        if (empty($files)) {
            return false;
        }

        $zip = new ZipArchive();
        if ($zip->open($zipPath, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) {
            return false;
        }

        $sinceFlush = 0;
        foreach ($files as $name) {
            $zip->addFile($folder . '/' . $name, $name);
            // Store (no compression) — photos are already compressed, and it
            // keeps CPU/memory low.
            $zip->setCompressionName($name, ZipArchive::CM_STORE);
            if (++$sinceFlush >= 20) {
                // Flush what's queued to disk and reopen to release memory.
                if (! $zip->close()) {
                    return false;
                }
                $sinceFlush = 0;
                if ($zip->open($zipPath) !== true) {
                    return false;
                }
            }
        }

        return $zip->close() && is_file($zipPath) && filesize($zipPath) > 0;
    }

    /** Recursively delete a directory and its contents. */
    private function rrmdir(string $dir): void
    {
        if (! is_dir($dir)) {
            return;
        }
        foreach (scandir($dir) ?: [] as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            $path = $dir . '/' . $entry;
            is_dir($path) ? $this->rrmdir($path) : @unlink($path);
        }
        @rmdir($dir);
    }

    /**
     * Download a SINGLE public Drive photo directly as an image (no ZIP).
     *
     * Request body:
     *   file_id    string   the Drive file id (required)
     *   file_name  string   suggested filename (optional)
     */
    public function file(Request $request): StreamedResponse|JsonResponse
    {
        $data = $request->validate([
            'file_id' => ['required', 'string', 'max:255'],
            'file_name' => ['nullable', 'string', 'max:255'],
        ]);

        @set_time_limit(0);
        // One original photo is about 40 MB and is held in memory while it is sent.
        @ini_set('memory_limit', '512M');

        try {
            $bytes = $this->downloader->download($data['file_id']);
        } catch (Throwable) {
            $bytes = null;
        }

        if ($bytes === null) {
            return response()->json([
                'message' => 'That photo could not be downloaded. Make sure the '
                    . 'Drive folder is shared “Anyone with the link”.',
            ], 422);
        }

        $name = $this->withExtension($data['file_name'] ?? $data['file_id'], $bytes);
        $mime = $this->mimeFor($bytes);

        return response()->streamDownload(function () use ($bytes) {
            echo $bytes;
        }, $name, [
            'Content-Type' => $mime,
            'Content-Length' => (string) strlen($bytes),
        ]);
    }

    /** Map detected bytes to an image MIME type. */
    private function mimeFor(string $bytes): string
    {
        return match ($this->detectExtension($bytes)) {
            'png' => 'image/png',
            'gif' => 'image/gif',
            'webp' => 'image/webp',
            'bmp' => 'image/bmp',
            default => 'image/jpeg',
        };
    }

    /**
     * Ensure the filename ends in a real image extension. If it already has a
     * common image extension, keep it; otherwise detect the type from the
     * bytes (magic numbers) and append the right one so files preview on all
     * operating systems.
     */
    private function withExtension(string $name, string $bytes): string
    {
        if (preg_match('/\.(jpe?g|png|webp|gif|heic|tiff?|bmp)$/i', $name)) {
            return $name;
        }
        $ext = $this->detectExtension($bytes);
        return $name . '.' . $ext;
    }

    /**
     * Same as withExtension() but reads only the first bytes of a file on disk
     * (so we never load the whole image into memory just to name it).
     */
    private function withExtensionFromFile(string $name, string $path): string
    {
        if (preg_match('/\.(jpe?g|png|webp|gif|heic|tiff?|bmp)$/i', $name)) {
            return $name;
        }
        $head = (string) @file_get_contents($path, false, null, 0, 12);
        return $name . '.' . $this->detectExtension($head);
    }

    private function detectExtension(string $bytes): string
    {
        $head = substr($bytes, 0, 12);
        if (str_starts_with($head, "\xFF\xD8\xFF")) {
            return 'jpg';
        }
        if (str_starts_with($head, "\x89PNG")) {
            return 'png';
        }
        if (str_starts_with($head, 'GIF8')) {
            return 'gif';
        }
        if (substr($head, 0, 4) === 'RIFF' && substr($head, 8, 4) === 'WEBP') {
            return 'webp';
        }
        if (str_starts_with($head, 'BM')) {
            return 'bmp';
        }
        return 'jpg'; // sensible default for wedding photos
    }

    private function slug(string $value): string
    {
        $slug = preg_replace('/[^a-z0-9]+/i', '_', $value) ?? '';
        return trim($slug, '_') ?: 'album';
    }

    /**
     * Keep filenames unique inside the zip (duplicates would overwrite).
     *
     * @param  array<string, bool>  $used
     */
    private function uniqueName(string $name, int $index, array &$used): string
    {
        $candidate = $name;
        if (isset($used[$candidate])) {
            $dot = strrpos($name, '.');
            if ($dot !== false) {
                $candidate = substr($name, 0, $dot) . "_{$index}" . substr($name, $dot);
            } else {
                $candidate = "{$name}_{$index}";
            }
        }
        $used[$candidate] = true;
        return $candidate;
    }
}
