#!/usr/bin/env python3
# The app's screen on an emulator, through uiautomator: what TalkBack gets to read, too. Needs adb on the PATH.
#   ANDROID_SERIAL=emulator-5596 android.py tree [bounds] | tap WORDS | type TEXT | wait WORDS [seconds] | shot FILE | sh COMMAND...
# `tap` and `wait` also take a class, such as EditText. `type` quotes the text for the phone's shell.
import subprocess as sp, sys, os, re, time, html, shlex
ADB=['adb','-s',os.environ['ANDROID_SERIAL']]
def a(*x,b=False): r=sp.run(ADB+list(x),capture_output=True); return r.stdout if b else r.stdout.decode(errors='replace')
def nodes():
    for _ in range(4):
        a('shell','uiautomator dump /sdcard/u.xml'); x=a('exec-out','cat /sdcard/u.xml')
        if '<node' in x: break
        time.sleep(1)
    out=[]
    for m in re.finditer(r'<node [^>]*>',x):
        g=lambda k: html.unescape((re.search(r' %s="([^"]*)"'%k,m[0]) or [0,''])[1])
        b=list(map(int,re.findall(r'\d+',g('bounds'))))
        out.append(dict(text=g('text'),desc=g('content-desc'),cls=g('class').split('.')[-1],click=g('clickable')=='true',b=b,pkg=g('package'),hint=g('hint')))
    return out
def find(w):
    l=[n for n in nodes() if w in n['text'] or w in n['desc'] or w==n['cls']]
    return sorted(l,key=lambda n:(not n['click'],))[0] if l else None
c=sys.argv[1]; v=sys.argv[2:]
if c=='tree':
    for n in nodes():
        if n['text'] or n['desc']: print(n['cls'],'|'.join(x for x in (n['text'],n['desc'] and 'desc='+n['desc']) if x).replace('\n','\\n')[:260],n['b'] if v else '')
elif c=='tap':
    for i in range(8):
        n=find(v[0])
        if n: a('shell',f"input tap {(n['b'][0]+n['b'][2])//2} {(n['b'][1]+n['b'][3])//2}"); print('tapped',(n['text'] or n['desc'])[:60]); break
        if i>=3: a('shell','input swipe 540 1700 540 900 200')
        time.sleep(1)
    else: print('NOT FOUND',v[0]); sys.exit(1)
elif c=='type': a('shell','input text '+shlex.quote(v[0]))
elif c=='wait':
    e=time.time()+float(v[1] if len(v)>1 else 20)
    while time.time()<e:
        n=find(v[0])
        if n: print('seen',(n['text'] or n['desc'])[:200]); break
        time.sleep(.5)
    else: print('NEVER SEEN',v[0]); sys.exit(1)
elif c=='shot': open(v[0],'wb').write(a('exec-out','screencap -p',b=True))
elif c=='sh': print(a('shell',' '.join(v)),end='')
