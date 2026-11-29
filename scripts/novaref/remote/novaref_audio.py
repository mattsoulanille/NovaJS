# -*- coding: utf-8 -*-
"""novaref audio helper: runs on the reference Mac (macOS 10.13, system
/usr/bin/python 2.7). Uploaded to ~/novaref by the novaref CLI next to
novaref_helper.py; every subcommand prints exactly one JSON line on stdout.

It reads and sets the system's default OUTPUT device through CoreAudio
(ctypes, nothing installed), so `record start --audio` can route the game's
sound to the BlackHole loopback device for the length of a recording and put
the previous output back afterwards. It never opens, reads or selects an
input device (the microphone is off limits). `set` only accepts a device
with output channels; the CLI only ever passes a "BlackHole" uid (the switch)
or the uid it saved before the switch (the restore).

Subcommands:
  list                       every device: id, name, uid, in/out channels,
                             plus the default output and system-output uids
  get                        the default output and system-output devices
  set <uid> [--system]       make <uid> the default output (and, with
                             --system, the default system/alert output)
"""
from __future__ import print_function

import ctypes
import ctypes.util
import json
import struct
import sys

CA = ctypes.cdll.LoadLibrary(ctypes.util.find_library('CoreAudio'))
CF = ctypes.cdll.LoadLibrary(ctypes.util.find_library('CoreFoundation'))


def fourcc(s):
    return struct.unpack('>I', s.encode('ascii'))[0]


class Address(ctypes.Structure):
    _fields_ = [('mSelector', ctypes.c_uint32), ('mScope', ctypes.c_uint32), ('mElement', ctypes.c_uint32)]


SYSTEM_OBJECT = 1
SCOPE_GLOBAL = fourcc('glob')
SCOPE_OUTPUT = fourcc('outp')
SCOPE_INPUT = fourcc('inpt')
SEL_DEVICES = fourcc('dev#')
SEL_DEFAULT_OUT = fourcc('dOut')
SEL_DEFAULT_SYSTEM_OUT = fourcc('sOut')
SEL_UID = fourcc('uid ')
SEL_NAME = fourcc('lnam')
SEL_STREAM_CONFIG = fourcc('slay')
SEL_TRANSLATE_UID = fourcc('uidd')

CA.AudioObjectGetPropertyDataSize.argtypes = [ctypes.c_uint32, ctypes.POINTER(Address), ctypes.c_uint32,
                                              ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)]
CA.AudioObjectGetPropertyData.argtypes = [ctypes.c_uint32, ctypes.POINTER(Address), ctypes.c_uint32,
                                          ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32), ctypes.c_void_p]
CA.AudioObjectSetPropertyData.argtypes = [ctypes.c_uint32, ctypes.POINTER(Address), ctypes.c_uint32,
                                          ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p]
CF.CFStringGetCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_long, ctypes.c_uint32]
CF.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]
CF.CFStringCreateWithCString.restype = ctypes.c_void_p
CF.CFRelease.argtypes = [ctypes.c_void_p]
UTF8 = 0x08000100


class AudioError(Exception):
    pass


def _size(obj, sel, scope=SCOPE_GLOBAL):
    addr = Address(sel, scope, 0)
    n = ctypes.c_uint32(0)
    err = CA.AudioObjectGetPropertyDataSize(obj, ctypes.byref(addr), 0, None, ctypes.byref(n))
    if err:
        raise AudioError('GetPropertyDataSize %d failed: %d' % (sel, err))
    return n.value


def _get(obj, sel, buf, scope=SCOPE_GLOBAL, qualifier=None, qsize=0):
    addr = Address(sel, scope, 0)
    n = ctypes.c_uint32(ctypes.sizeof(buf))
    err = CA.AudioObjectGetPropertyData(obj, ctypes.byref(addr), qsize, qualifier, ctypes.byref(n), ctypes.byref(buf))
    if err:
        raise AudioError('GetPropertyData %d failed: %d' % (sel, err))
    return n.value


def _cfstr(obj, sel):
    ref = ctypes.c_void_p(0)
    _get(obj, sel, ref)
    if not ref.value:
        return None
    out = ctypes.create_string_buffer(1024)
    ok = CF.CFStringGetCString(ref, out, 1024, UTF8)
    CF.CFRelease(ref)
    return out.value.decode('utf-8') if ok else None


def _channels(dev, scope):
    try:
        n = _size(dev, SEL_STREAM_CONFIG, scope)
    except AudioError:
        return 0
    buf = ctypes.create_string_buffer(n)
    _get(dev, SEL_STREAM_CONFIG, buf, scope)
    raw = buf.raw
    # AudioBufferList: UInt32 mNumberBuffers, then (pad to 8) AudioBuffer
    # {UInt32 mNumberChannels; UInt32 mDataByteSize; void *mData} each 16 bytes.
    count = struct.unpack_from('<I', raw, 0)[0]
    total = 0
    for i in range(count):
        total += struct.unpack_from('<I', raw, 8 + 16 * i)[0]
    return total


def devices():
    n = _size(SYSTEM_OBJECT, SEL_DEVICES) // 4
    ids = (ctypes.c_uint32 * n)()
    _get(SYSTEM_OBJECT, SEL_DEVICES, ids)
    out = []
    for dev in ids:
        out.append({'id': int(dev), 'name': _cfstr(dev, SEL_NAME), 'uid': _cfstr(dev, SEL_UID),
                    'out_ch': _channels(dev, SCOPE_OUTPUT), 'in_ch': _channels(dev, SCOPE_INPUT)})
    return out


def default_id(sel):
    dev = ctypes.c_uint32(0)
    _get(SYSTEM_OBJECT, sel, dev)
    return int(dev.value)


def describe(dev_id):
    return {'id': dev_id, 'name': _cfstr(dev_id, SEL_NAME), 'uid': _cfstr(dev_id, SEL_UID)}


def current():
    return {'output': describe(default_id(SEL_DEFAULT_OUT)),
            'system_output': describe(default_id(SEL_DEFAULT_SYSTEM_OUT))}


def set_default(uid, system):
    target = [d for d in devices() if d['uid'] == uid]
    if not target:
        raise AudioError('no audio device with uid %r' % uid)
    d = target[0]
    if d['out_ch'] <= 0:
        raise AudioError('%r has no output channels' % d['name'])
    before = current()
    sels = [SEL_DEFAULT_OUT] + ([SEL_DEFAULT_SYSTEM_OUT] if system else [])
    for sel in sels:
        val = ctypes.c_uint32(d['id'])
        addr = Address(sel, SCOPE_GLOBAL, 0)
        err = CA.AudioObjectSetPropertyData(SYSTEM_OBJECT, ctypes.byref(addr), 0, None, 4, ctypes.byref(val))
        if err:
            raise AudioError('SetPropertyData failed: %d' % err)
    return {'before': before, 'after': current()}


def main(argv):
    try:
        if not argv:
            raise AudioError('usage: list | get | set <uid> [--system]')
        cmd = argv[0]
        if cmd == 'list':
            res = {'devices': devices()}
            res.update(current())
        elif cmd == 'get':
            res = current()
        elif cmd == 'set':
            if len(argv) < 2:
                raise AudioError('usage: set <uid> [--system]')
            res = set_default(argv[1].decode('utf-8') if isinstance(argv[1], bytes) else argv[1], '--system' in argv[2:])
        else:
            raise AudioError('unknown command %r' % cmd)
        res['ok'] = True
        print(json.dumps(res))
        return 0
    except AudioError as e:
        print(json.dumps({'ok': False, 'error': str(e)}))
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
