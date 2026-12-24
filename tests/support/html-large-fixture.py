import base64, pathlib, random, struct, sys, zlib
root = pathlib.Path(sys.argv[1])
rng = random.Random(932)
def chunk(kind, content):
    return struct.pack('>I', len(content)) + kind + content + struct.pack('>I', zlib.crc32(kind+content))
with (root/'sample.html').open('wb') as out:
    out.write(b'<!doctype html><meta charset=utf-8><style>article{position:relative;width:640px;height:640px;margin:1em auto}img{width:100%;height:100%}p{position:absolute;top:1em;color:transparent;background:transparent;font-size:24px}body{background:#dae7ed;font-family:system-ui}</style><h1>Synthetic document: 128 pages</h1><button onclick="this.textContent=42">Run local calculation</button>')
    for i in range(128):
        pixels = b''.join(b'\x00' + rng.randbytes(640*3) for line in range(640))
        png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR',struct.pack('>IIBBBBB',640,640,8,2,0,0,0)) + chunk(b'IDAT',zlib.compress(pixels,1)) + chunk(b'IEND',b'')
        out.write(f'<article id=p{i+1}><img loading=lazy decoding=async src="data:image/png;base64,'.encode())
        out.write(base64.b64encode(png))
        out.write(f'"><p><span>Synthetic </span><span>paragraph {i+1}</span><br>Selectable line {i+1}</p></article>'.encode())
(root/'neighbor.txt').write_text('SYNTHETIC_DENIED_TOKEN')
