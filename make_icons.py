import struct, zlib, os, math

def make_png(size, path):
    # RGBA image
    pixels = [[(20,22,28,255) for _ in range(size)] for __ in range(size)]
    def setp(x,y,rgba):
        if 0<=x<size and 0<=y<size:
            pixels[y][x]=rgba
    def blend(x,y,rgba):
        if 0<=x<size and 0<=y<size:
            r,g,b,a = rgba
            br,bg,bb,ba = pixels[y][x]
            aa=a/255.0
            ia=1-aa
            pixels[y][x]=(int(r*aa+br*ia),int(g*aa+bg*ia),int(b*aa+bb*ia),255)
    def fill_circle(cx,cy,r,color):
        r2=r*r
        for y in range(int(cy-r-1), int(cy+r+2)):
            for x in range(int(cx-r-1), int(cx+r+2)):
                dx=x+0.5-cx; dy=y+0.5-cy
                d2=dx*dx+dy*dy
                if d2 <= (r+0.5)*(r+0.5):
                    # simple antialias
                    d = math.sqrt(d2)
                    if d > r-0.5:
                        a = int(color[3] * max(0, min(1, r+0.5-d)))
                        blend(x,y,(color[0],color[1],color[2],a))
                    else:
                        setp(x,y,color)
    def stroke_circle(cx,cy,r,w,color):
        for y in range(int(cy-r-w-1), int(cy+r+w+2)):
            for x in range(int(cx-r-w-1), int(cx+r+w+2)):
                dx=x+0.5-cx; dy=y+0.5-cy
                d=math.sqrt(dx*dx+dy*dy)
                dist=abs(d-r)
                if dist <= w/2+0.5:
                    a = int(color[3] * max(0, min(1, w/2+0.5-dist)))
                    blend(x,y,(color[0],color[1],color[2],a))
    def draw_line(x0,y0,x1,y1,w,color):
        # distance from point to segment
        xmin=int(min(x0,x1)-w-2); xmax=int(max(x0,x1)+w+2)
        ymin=int(min(y0,y1)-w-2); ymax=int(max(y0,y1)+w+2)
        vx=x1-x0; vy=y1-y0; l2=vx*vx+vy*vy
        for y in range(ymin,ymax+1):
            for x in range(xmin,xmax+1):
                if l2==0: t=0
                else: t=max(0,min(1,((x+0.5-x0)*vx+(y+0.5-y0)*vy)/l2))
                px=x0+t*vx; py=y0+t*vy
                d=math.sqrt((x+0.5-px)**2+(y+0.5-py)**2)
                if d <= w/2+0.5:
                    a=int(color[3]*max(0,min(1,w/2+0.5-d)))
                    blend(x,y,(color[0],color[1],color[2],a))
    def fill_round_rect(x0,y0,x1,y1,rad,color):
        for y in range(y0,y1):
            for x in range(x0,x1):
                # inside rounded rect?
                dx=0; dy=0
                if x < x0+rad: dx = x0+rad - (x+0.5)
                elif x >= x1-rad: dx = (x+0.5) - (x1-rad)
                if y < y0+rad: dy = y0+rad - (y+0.5)
                elif y >= y1-rad: dy = (y+0.5) - (y1-rad)
                if dx*dx+dy*dy <= (rad+0.5)*(rad+0.5):
                    if dx*dx+dy*dy > (rad-0.5)*(rad-0.5) and (dx>0 and dy>0):
                        d=math.sqrt(dx*dx+dy*dy)
                        a=int(color[3]*max(0,min(1,rad+0.5-d)))
                        blend(x,y,(color[0],color[1],color[2],a))
                    else:
                        setp(x,y,color)

    # background rounded rect
    margin = max(1, size//16)
    rad = max(2, size//5)
    fill_round_rect(margin, margin, size-margin, size-margin, rad, (20,22,28,255))

    cx, cy = size/2, size*0.54
    r = size*0.27
    # ring
    stroke_circle(cx,cy,r,max(1.5,size*0.055),(45,212,191,255))
    # center dot
    fill_circle(cx,cy,max(1.5,size*0.035),(229,231,235,255))
    # hands
    draw_line(cx,cy,cx,cy-r*0.62,max(1.5,size*0.04),(229,231,235,255))
    draw_line(cx,cy,cx+r*0.45,cy+r*0.18,max(1.2,size*0.032),(96,165,250,255))
    # top knob
    kw=max(2,size*0.16); kh=max(1.5,size*0.06)
    kx=cx-kw/2; ky=size*0.18
    fill_round_rect(int(kx),int(ky),int(kx+kw),int(ky+kh),max(1,int(kh/3)),(148,163,184,255))
    draw_line(cx,ky,cx,ky+kh*0.9,max(1,size*0.04),(148,163,184,255))
    # small accent
    fill_circle(size*0.72, size*0.30, max(1.2,size*0.04),(45,212,191,255))

    # encode PNG
    raw = bytearray()
    for row in pixels:
        raw.append(0) # filter type 0
        for (r,g,b,a) in row:
            raw.extend([r,g,b,a])
    def chunk(t, data):
        c = struct.pack('>I', len(data)) + t + data + struct.pack('>I', zlib.crc32(t + data) & 0xffffffff)
        return c
    out = bytearray(b'\x89PNG\r\n\x1a\n')
    out += chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0))
    out += chunk(b'IDAT', zlib.compress(bytes(raw), 9))
    out += chunk(b'IEND', b'')
    with open(path, 'wb') as f: f.write(out)
    print('wrote', path, os.path.getsize(path))

base = r"C:\Users\smart pc\AppData\Local\Temp\opencode\chronotab\icons"
for s in (16,48,128):
    make_png(s, os.path.join(base, f'icon{s}.png'))
