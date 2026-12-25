"""Read committed blobs without buffering a whole change set in memory."""


def read_blob(reader, oid):
    """Exchange one object ID and one length-prefixed response with git cat-file."""
    reader.stdin.write(oid.encode("ascii") + b"\n")
    reader.stdin.flush()
    fields = reader.stdout.readline().split()
    if len(fields) != 3 or fields[:2] != [oid.encode("ascii"), b"blob"]:
        raise ValueError(f"Expected Git blob {oid}, got {fields!r}")
    size = int(fields[2])
    content = reader.stdout.read(size)
    if len(content) != size or reader.stdout.read(1) != b"\n":
        raise ValueError(f"Incomplete Git blob {oid}")
    return content.decode("utf-8")
