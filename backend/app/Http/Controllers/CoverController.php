<?php

namespace App\Http\Controllers;

use App\Models\Project;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

/**
 * Album cover photos uploaded by the studio admin.
 *
 * The browser converts every upload to a JPEG at the recommended size before
 * sending it, so the server only accepts JPEG. Files are kept in private
 * storage and served through the covers route.
 */
class CoverController extends Controller
{
    private const DIR = 'covers';
    private const MAX_KB = 5120;
    private const NAME_PATTERN = '/^\d+-[A-Za-z0-9]{24}\.jpg$/';

    public function store(Request $request, Project $project): JsonResponse
    {
        $request->validate([
            'cover' => ['required', 'file', 'max:'.self::MAX_KB],
        ]);

        $file = $request->file('cover');
        // Check the file's actual content, not just its name.
        $mime = (new \finfo(FILEINFO_MIME_TYPE))->file($file->getRealPath());
        if ($mime !== 'image/jpeg') {
            return response()->json(['message' => 'The cover must be a JPEG image.'], 422);
        }

        $this->deleteStoredCover($project->cover);

        $name = $project->id.'-'.Str::random(24).'.jpg';
        Storage::disk('local')->putFileAs(self::DIR, $file, $name);

        $url = $request->root().'/api/covers/'.$name;
        $project->update(['cover' => $url]);

        return response()->json(['cover' => $url]);
    }

    public function show(string $file): Response
    {
        if (! preg_match(self::NAME_PATTERN, $file)) {
            abort(404);
        }

        $path = Storage::disk('local')->path(self::DIR.'/'.$file);
        if (! is_file($path)) {
            abort(404);
        }

        return response()->file($path, [
            'Content-Type' => 'image/jpeg',
            'Cache-Control' => 'public, max-age=86400',
        ]);
    }

    /** Remove the previous cover if it was uploaded here (not a Drive link). */
    private function deleteStoredCover(?string $cover): void
    {
        if ($cover && preg_match('#/api/covers/([^/]+)$#', $cover, $m)
            && preg_match(self::NAME_PATTERN, $m[1])) {
            Storage::disk('local')->delete(self::DIR.'/'.$m[1]);
        }
    }
}
