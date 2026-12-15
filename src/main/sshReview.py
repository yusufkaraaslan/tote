"""Remote, read-only part of Git review. Invoked with Python's isolated mode.
Names arrive over stdin as JSON. Only an explicitly selected regular file
can return content. A scan returns metadata and bounded hashes.
"""
import hashlib
import json
import os
import stat
import sys

ROOT = os.open('.', os.O_RDONLY | os.O_DIRECTORY)
READ = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
BUDGET = 64 * 1024 * 1024


def parent(name):
    parts = name.split('/')
    if any(p in ('', '.', '..') or p.lower() == '.git' for p in parts):
        raise ValueError('Invalid workspace path')
    fd = os.dup(ROOT)
    try:
        for part in parts[:-1]:
            child = os.open(part, READ | os.O_DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = child
        return fd, parts[-1]
    except Exception:
        os.close(fd)
        raise


def stamp(s):
    if not stat.S_ISREG(s.st_mode):
        return ['120000' if stat.S_ISLNK(s.st_mode) else 'special', 0, '', '', '']
    mode = '100755' if s.st_mode & 0o111 else '100644'
    return [mode, s.st_size, str(s.st_mtime_ns), str(s.st_ctime_ns), str(s.st_ino)]


def read_file(fd, leaf, expected, limit):
    if expected[0] not in ('100644', '100755') or not 0 <= expected[1] <= limit:
        raise ValueError('Unsupported file')
    with os.fdopen(os.open(leaf, READ, dir_fd=fd), 'rb') as f:
        if stamp(os.fstat(f.fileno())) != expected:
            raise ValueError('File changed')
        data = f.read(expected[1] + 1)
        if len(data) != expected[1] or stamp(os.fstat(f.fileno())) != expected:
            raise ValueError('File changed')
        return data


def inspect(entry):
    global BUDGET
    name, cached = entry
    try:
        fd, leaf = parent(name)
        try:
            current = stamp(os.stat(leaf, dir_fd=fd, follow_symlinks=False))
            mode, size = current[:2]
            if (cached and mode in ('100644', '100755') and mode == cached[0]
                    and current[:4] != cached[:4] and size <= min(BUDGET, 4 * 1024 * 1024)):
                BUDGET -= size
                data = read_file(fd, leaf, current, 4 * 1024 * 1024)
                h = hashlib.new('sha256' if cached[4] == 64 else 'sha1')
                h.update(('blob %d\0' % size).encode('ascii'))
                h.update(data)
                return current + [h.hexdigest()]
            return current
        finally:
            os.close(fd)
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        return ['unavailable', 0, '', '', '']


try:
    request = json.load(sys.stdin)
    if 'read' in request:
        directory, filename = parent(request['read'])
        try:
            sys.stdout.buffer.write(read_file(directory, filename, request['stamp'], 768 * 1024))
        finally:
            os.close(directory)
    else:
        json.dump([inspect(e) for e in request['entries']], sys.stdout, separators=(',', ':'))
except Exception:
    sys.exit(3)
finally:
    os.close(ROOT)
