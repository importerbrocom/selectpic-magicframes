<?php

namespace App\Http\Controllers;

use App\Services\DrivePublicDownloader;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\StreamedResponse;
use Throwable;

/**
 * Single-photo download: the original file of one Drive photo, sent to the
 * browser. Selected photos are saved one at a time by the browser, so no
 * archive is built on the server.
 */
class PhotoDownloadController extends Controller
{
    public function __construct(private DrivePublicDownloader $downloader)
    {
    }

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

        // Never send anything that is not an image. A Google error page saved as
        // a .jpg is what made photos look corrupted.
        if ($bytes === null || $bytes === '' || ! $this->isImage($bytes)) {
            return response()->json([
                'message' => 'That photo could not be downloaded as an image. Check that the Drive folder is shared “Anyone with the link”, then try again.',
            ], 422);
        }

        // The exact name from Google Drive, unchanged.
        $name = $this->downloader->fileName($data['file_id'])
            ?? ($data['file_name'] ?? $data['file_id']);
        $name = $this->withExtension($name, $bytes);

        return response()->streamDownload(function () use ($bytes) {
            echo $bytes;
        }, $name, [
            'Content-Type' => $this->mimeFor($bytes),
            'Content-Length' => (string) strlen($bytes),
            'X-Photo-Name' => rawurlencode($name),
            'Access-Control-Expose-Headers' => 'X-Photo-Name',
            'Cache-Control' => 'no-store',
        ]);
    }

    /** True when the bytes start with the signature of a known image format. */
    private function isImage(string $bytes): bool
    {
        $head = substr($bytes, 0, 16);

        return str_starts_with($head, "\xFF\xD8\xFF")          // JPEG
            || str_starts_with($head, "\x89PNG\r\n\x1a\n")    // PNG
            || str_starts_with($head, 'GIF87a')
            || str_starts_with($head, 'GIF89a')
            || (substr($head, 0, 4) === 'RIFF' && substr($head, 8, 4) === 'WEBP')
            || str_starts_with($head, "II*\x00")                // TIFF (little endian)
            || str_starts_with($head, "MM\x00*")                // TIFF (big endian)
            || substr($head, 4, 4) === 'ftyp'                    // HEIC / HEIF / CR3
            || str_starts_with($head, 'BM');                     // BMP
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
        // Keep any existing extension (including RAW formats) unchanged.
        if (preg_match('/\.[A-Za-z0-9]{2,5}$/', $name)) {
            return $name;
        }
        $ext = $this->detectExtension($bytes);
        return $name . '.' . $ext;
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
}
