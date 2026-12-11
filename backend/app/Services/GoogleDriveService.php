<?php

namespace App\Services;

use Google\Client as GoogleClient;
use Google\Service\Drive as GoogleDrive;
use RuntimeException;

/**
 * Thin wrapper around the Google Drive API that lists the image files
 * contained in a given Drive folder.
 *
 * Authentication supports two strategies, resolved in this order:
 *   1. A service account JSON key file (GOOGLE_APPLICATION_CREDENTIALS /
 *      google.service_account), suitable for private folders shared with the
 *      service account.
 *   2. An API key (google.api_key), suitable for publicly shared folders.
 */
class GoogleDriveService
{
    private GoogleDrive $drive;

    public function __construct()
    {
        $client = new GoogleClient();
        $client->setApplicationName(config('app.name', 'SelectPic MagicFrames'));
        $client->setScopes([GoogleDrive::DRIVE_READONLY]);

        $serviceAccount = config('services.google.service_account');
        $apiKey = config('services.google.api_key');

        if ($serviceAccount && file_exists($serviceAccount)) {
            $client->setAuthConfig($serviceAccount);
        } elseif ($apiKey) {
            $client->setDeveloperKey($apiKey);
        } else {
            throw new RuntimeException(
                'Google Drive credentials are not configured. Set GOOGLE_SERVICE_ACCOUNT_JSON or GOOGLE_DRIVE_API_KEY.'
            );
        }

        $this->drive = new GoogleDrive($client);
    }

    /**
     * List image files inside a Drive folder.
     *
     * @return array<int, array{
     *     file_id: string,
     *     name: string,
     *     mime_type: string,
     *     thumbnail_link: ?string,
     *     web_view_link: ?string,
     *     image_url: string
     * }>
     */
    public function listImages(string $folderId): array
    {
        $images = [];
        $pageToken = null;

        do {
            $response = $this->drive->files->listFiles([
                'q' => sprintf(
                    "'%s' in parents and mimeType contains 'image/' and trashed = false",
                    addslashes($folderId)
                ),
                'fields' => 'nextPageToken, files(id, name, mimeType, thumbnailLink, webViewLink)',
                'pageSize' => 100,
                'pageToken' => $pageToken,
                'supportsAllDrives' => true,
                'includeItemsFromAllDrives' => true,
            ]);

            foreach ($response->getFiles() as $file) {
                $images[] = [
                    'file_id' => $file->getId(),
                    'name' => $file->getName(),
                    'mime_type' => $file->getMimeType(),
                    'thumbnail_link' => $file->getThumbnailLink(),
                    'web_view_link' => $file->getWebViewLink(),
                    // Direct-view URL that works for publicly shared files.
                    'image_url' => sprintf('https://drive.google.com/uc?export=view&id=%s', $file->getId()),
                ];
            }

            $pageToken = $response->getNextPageToken();
        } while ($pageToken);

        return $images;
    }

    /**
     * List the direct sub-folders of a Drive folder.
     *
     * @return array<int, array{id: string, name: string}>
     */
    public function listFolders(string $folderId): array
    {
        $folders = [];
        $pageToken = null;

        do {
            $response = $this->drive->files->listFiles([
                'q' => sprintf(
                    "'%s' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false",
                    addslashes($folderId)
                ),
                'fields' => 'nextPageToken, files(id, name)',
                'pageSize' => 100,
                'pageToken' => $pageToken,
                'supportsAllDrives' => true,
                'includeItemsFromAllDrives' => true,
            ]);

            foreach ($response->getFiles() as $file) {
                $folders[] = ['id' => $file->getId(), 'name' => $file->getName()];
            }

            $pageToken = $response->getNextPageToken();
        } while ($pageToken);

        return $folders;
    }

    /**
     * List images in a folder and in every sub-folder, at any depth.
     * Each image also carries the `folder_id` / `folder_path` it lives in.
     * Iterative (no recursion limit) with a visited set as a loop guard.
     *
     * @return array<int, array<string, mixed>>
     */
    public function listImagesRecursive(string $folderId): array
    {
        $images = [];
        $seen = [$folderId => true];
        $queue = [['id' => $folderId, 'path' => '']];

        while ($queue) {
            $folder = array_shift($queue);

            foreach ($this->listImages($folder['id']) as $image) {
                $image['folder_id'] = $folder['id'];
                $image['folder_path'] = $folder['path'];
                $images[] = $image;
            }

            foreach ($this->listFolders($folder['id']) as $sub) {
                if (isset($seen[$sub['id']])) {
                    continue;
                }
                $seen[$sub['id']] = true;
                $queue[] = [
                    'id' => $sub['id'],
                    'path' => ltrim($folder['path'].'/'.$sub['name'], '/'),
                ];
            }
        }

        return $images;
    }
}
