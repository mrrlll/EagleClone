using Microsoft.Win32.SafeHandles;

namespace EagleClone.Html;

// Every response keeps its own logical offset, while all reads use the approved handle.
internal sealed class ResourceStream(SafeFileHandle file, long start, long length) : Stream
{
    private readonly object positionLock = new();
    private long position;
    public override bool CanRead => true;
    public override bool CanSeek => true;
    public override bool CanWrite => false;
    public override long Length => length;
    public override long Position
    {
        get { lock (positionLock) return position; }
        set => Seek(value, SeekOrigin.Begin);
    }

    public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));

    public override int Read(Span<byte> buffer)
    {
        lock (positionLock)
        {
            var count = (int)Math.Min(buffer.Length, Math.Max(0, length - position));
            if (count == 0) return 0;
            var read = RandomAccess.Read(file, buffer[..count], start + position);
            position += read;
            return read;
        }
    }

    public override long Seek(long offset, SeekOrigin origin)
    {
        lock (positionLock)
        {
            var next = checked(offset + (origin switch
            {
                SeekOrigin.Begin => 0,
                SeekOrigin.Current => position,
                SeekOrigin.End => length,
                _ => throw new ArgumentOutOfRangeException(nameof(origin))
            }));
            if (next < 0) throw new IOException();
            return position = next;
        }
    }

    public override void Flush() { }
    public override void SetLength(long value) => throw new NotSupportedException();
    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
}
