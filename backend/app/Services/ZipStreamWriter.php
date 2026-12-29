<?php

namespace App\Services;

use RuntimeException;

/**
 * Minimal ZIP writer. Files are added one at a time, and their bytes are
 * copied in chunks, so no whole photo is held in memory. Uses the STORE method
 * (no compression), since photos are already compressed.
 *
 * Writes to a file path. The caller finishes the archive, checks it, and only
 * then sends it, so a cut-off request can never leave a half-written ZIP.
 */
class ZipStreamWriter
{
    /** @var array<int, array<string, mixed>> central-directory records */
    private array $records = [];

    private int $offset = 0;

    private mixed $out;

    /**
     * @param array{offset: int, records: array<int, array<string, mixed>>}|null $resume
     *        Progress saved by an earlier request. When given, new entries are
     *        appended after the saved offset, and anything beyond it is dropped.
     */
    public function __construct(string $target, ?array $resume = null)
    {
        if ($resume === null) {
            $this->out = fopen($target, 'wb');
        } else {
            $this->out = fopen($target, 'c+b');
            $this->offset = (int) $resume['offset'];
            $this->records = array_values($resume['records']);
            if ($this->out !== false) {
                ftruncate($this->out, $this->offset);
                fseek($this->out, $this->offset);
            }
        }
        if ($this->out === false) {
            throw new RuntimeException('Cannot open output stream.');
        }
    }

    /** Progress to save between requests. */
    public function state(): array
    {
        return ['offset' => $this->offset, 'records' => $this->records];
    }

    /**
     * Add one file to the archive, streaming its bytes from a local path.
     */
    public function addFile(string $name, string $path): void
    {
        $size = (int) filesize($path);
        $crc = (int) hexdec(hash_file('crc32b', $path));
        $name = $this->sanitize($name);
        $nameLen = strlen($name);
        $mtime = $this->dosTime(time());

        // Local file header (signature 0x04034b50).
        $header = pack('V', 0x04034b50)
            . pack('v', 20)          // version needed
            . pack('v', 0x0800)      // flags: UTF-8 filename
            . pack('v', 0)           // method: store
            . pack('V', $mtime)      // mod time + date
            . pack('V', $crc)        // crc-32
            . pack('V', $size)       // compressed size
            . pack('V', $size)       // uncompressed size
            . pack('v', $nameLen)
            . pack('v', 0)           // extra field length
            . $name;

        $this->write($header);

        // Stream the file body in chunks.
        $in = fopen($path, 'rb');
        if ($in === false) {
            throw new RuntimeException('Cannot read ' . $path);
        }
        while (! feof($in)) {
            $chunk = fread($in, 262144);
            if ($chunk === false) {
                break;
            }
            $this->write($chunk);
        }
        fclose($in);

        $this->records[] = [
            'name' => $name,
            'crc' => $crc,
            'size' => $size,
            'offset' => $this->offset,
            'mtime' => $mtime,
            'nameLen' => $nameLen,
        ];

        $this->offset += strlen($header) + $size;
    }

    /** Number of files added so far. */
    public function count(): int
    {
        return count($this->records);
    }

    public function close(): void
    {
        if (is_resource($this->out)) {
            fclose($this->out);
        }
    }

    /** Write the central directory and end-of-archive record. */
    public function finish(): void
    {
        $cdStart = $this->offset;
        $cdSize = 0;

        foreach ($this->records as $r) {
            $record = pack('V', 0x02014b50) // central dir signature
                . pack('v', 20)             // version made by
                . pack('v', 20)             // version needed
                . pack('v', 0x0800)         // flags: UTF-8
                . pack('v', 0)              // method: store
                . pack('V', $r['mtime'])
                . pack('V', $r['crc'])
                . pack('V', $r['size'])     // compressed
                . pack('V', $r['size'])     // uncompressed
                . pack('v', $r['nameLen'])
                . pack('v', 0)              // extra len
                . pack('v', 0)              // comment len
                . pack('v', 0)              // disk number
                . pack('v', 0)              // internal attrs
                . pack('V', 0)              // external attrs
                . pack('V', $r['offset'])   // local header offset
                . $r['name'];
            $this->write($record);
            $cdSize += strlen($record);
        }

        $count = count($this->records);
        $end = pack('V', 0x06054b50) // end of central dir signature
            . pack('v', 0)           // this disk
            . pack('v', 0)           // cd start disk
            . pack('v', $count)      // records on this disk
            . pack('v', $count)      // total records
            . pack('V', $cdSize)
            . pack('V', $cdStart)
            . pack('v', 0);          // comment length
        $this->write($end);

        fflush($this->out);
    }

    private function write(string $bytes): void
    {
        fwrite($this->out, $bytes);
    }

    /** DOS date/time packed into a single 32-bit value. */
    private function dosTime(int $ts): int
    {
        $d = getdate($ts);
        $year = max(1980, $d['year']);
        $dosDate = (($year - 1980) << 9) | ($d['mon'] << 5) | $d['mday'];
        $dosTime = ($d['hours'] << 11) | ($d['minutes'] << 5) | ((int) ($d['seconds'] / 2));

        return ($dosDate << 16) | $dosTime;
    }

    /** Keep names safe inside the archive (no leading slash / traversal). */
    private function sanitize(string $name): string
    {
        $name = str_replace('\\', '/', $name);
        $name = ltrim($name, '/');
        $name = str_replace('../', '', $name);

        return $name !== '' ? $name : 'photo';
    }
}
