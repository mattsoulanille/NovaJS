#!/usr/bin/env python3
"""Stands in for `ssh` in the lock specs (first on PATH, named "ssh"): drops
the options and the target and runs the last argument in a shell whose HOME is
$FAKE_SEAL. Like sshd, it runs the command in a session of its own and only
shows it an end of file when this process goes away. Exits 255 while
$FAKE_SEAL/unreachable exists."""
import os
import subprocess
import sys
import threading

home = os.environ['FAKE_SEAL']
if os.path.exists(os.path.join(home, 'unreachable')):
    sys.stderr.write('ssh: connect to host fake port 22: Operation timed out\n')
    sys.exit(255)
env = dict((k, v) for k, v in os.environ.items() if not k.startswith('NOVAREF_'))
env['HOME'] = home
child = subprocess.Popen(['/bin/bash', '-c', sys.argv[-1]], stdin=subprocess.PIPE, env=env, cwd=home,
                         start_new_session=True)


def relay():
    try:
        while True:
            data = os.read(0, 65536)
            if not data:
                break
            child.stdin.write(data)
            child.stdin.flush()
        child.stdin.close()
    except OSError:
        pass


threading.Thread(target=relay, daemon=True).start()
code = child.wait()
sys.stdout.flush()
os._exit(code if code >= 0 else 255)
