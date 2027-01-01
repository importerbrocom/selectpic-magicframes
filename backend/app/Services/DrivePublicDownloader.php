<?php

namespace App\Services;

use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use RuntimeException;

/**
 * Downloads the bytes of a PUBLIC ("anyone with the link") Google Drive file
 * without requiring Google API credentials.
 *
 * It hits the user-facing download endpoint and, for larger files, follows
 * Google's "can't scan for viruses" confirmation step. This matches the app's
 * public-folder model (the same folders the frontend reads with an API key),
 * so no service account is needed just to build ZIPs.
 */
class DrivePublicDownloader
{
    private const BASE = 'https://drive.google.com/uc?export=download';

    private const USERCONTENT = 'https://drive.usercontent.google.com/download';

    /**
     * Fetch a public Drive file's raw bytes. Returns null if it can't be
     * retrieved (so the caller can skip it and continue the ZIP).
     */
    public function download(string $fileId): ?string
    {
        // Original file through the Drive API when a key is set.
        $key = $this->apiKey();
        if ($key !== null) {
            $api = Http::timeout(120)->get(
                'https://www.googleapis.com/drive/v3/files/'.rawurlencode($fileId),
                ['alt' => 'media', 'supportsAllDrives' => 'true', 'key' => $key],
            );
            $type = strtolower((string) $api->header('Content-Type'));
            if ($api->successful() && $api->body() !== '' && ! str_contains($type, 'text/html')) {
                return $api->body();
            }
        }

        $response = Http::withOptions(['allow_redirects' => true])
            ->timeout(60)
            ->get(self::BASE, ['id' => $fileId]);

        if (! $response->successful()) {
            return $this->downloadViaUsercontent($fileId);
        }

        $body = $response->body();
        $contentType = strtolower($response->header('Content-Type') ?? '');

        // Small files come straight back. Large files return an HTML page with
        // a confirmation token that must be echoed back to get the bytes.
        if (str_contains($contentType, 'text/html')) {
            $confirm = $this->extractConfirmToken($body);
            if ($confirm === null) {
                // Newer Drive responses no longer embed a token on this host;
                // the usercontent endpoint serves the bytes directly.
                return $this->downloadViaUsercontent($fileId);
            }
            $response = Http::withOptions(['allow_redirects' => true])
                ->timeout(120)
                ->get(self::BASE, [
                    'id' => $fileId,
                    'confirm' => $confirm,
                ]);
            if (! $response->successful()) {
                return $this->downloadViaUsercontent($fileId);
            }
            $body = $response->body();
            // Still HTML => not actually downloadable (private / not found).
            $ct = strtolower($response->header('Content-Type') ?? '');
            if (str_contains($ct, 'text/html')) {
                return $this->downloadViaUsercontent($fileId);
            }
        }

        return $body !== '' ? $body : null;
    }

    /**
     * Fallback host that Google now uses for large public downloads. It
     * returns the bytes directly (with a confirm param when prompted).
     */
    private function downloadViaUsercontent(string $fileId): ?string
    {
        foreach (['', 't'] as $confirm) {
            $params = ['id' => $fileId, 'export' => 'download'];
            if ($confirm !== '') {
                $params['confirm'] = $confirm;
            }
            $response = Http::withOptions(['allow_redirects' => true])
                ->timeout(120)
                ->get(self::USERCONTENT, $params);

            if (! $response->successful()) {
                continue;
            }
            $ct = strtolower($response->header('Content-Type') ?? '');
            $body = $response->body();
            if (! str_contains($ct, 'text/html') && $body !== '') {
                return $body;
            }
        }

        return null;
    }

    /** The file's exact name in Google Drive, or null if it can't be read. */
    public function fileName(string $fileId): ?string
    {
        $key = $this->apiKey();
        if ($key === null) {
            return null;
        }

        try {
            $response = Http::timeout(20)->get(
                'https://www.googleapis.com/drive/v3/files/'.rawurlencode($fileId),
                ['fields' => 'name', 'supportsAllDrives' => 'true', 'key' => $key],
            );
        } catch (\Throwable) {
            return null;
        }

        $name = $response->successful() ? $response->json('name') : null;

        return is_string($name) && $name !== '' ? $name : null;
    }

    /** The server's Google API key, or null when none is configured. */
    private function apiKey(): ?string
    {
        $key = config('services.google.api_key');

        return is_string($key) && $key !== '' ? $key : null;
    }

    private function extractConfirmToken(string $html): ?string
    {
        if (preg_match('/confirm=([0-9A-Za-z_-]+)/', $html, $m)) {
            return $m[1];
        }
        if (preg_match('/name="confirm"\s+value="([^"]+)"/', $html, $m)) {
            return $m[1];
        }
        return null;
    }

}
