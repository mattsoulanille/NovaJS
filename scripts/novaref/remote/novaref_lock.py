# -*- coding: utf-8 -*-
"""novaref drive lock: runs on the reference Mac (system /usr/bin/python 2.7,
stdlib only; also runs under python3 for the specs). One machine, one lock:
every novaref, on whatever computer, asks this script.

novaref uploads it as ~/novaref/lib/novaref_lock-<sha1>.py (a new version is
a new file, so nothing is ever overwritten under a running command) and it
keeps its state in ~/novaref/lock/:

  mutex          flock'd for a few ms around every look at or change of the rest
  held           the drive lock: flock'd by the holder's `hold` process for as
                 long as it drives. The kernel drops it when that process dies.
  holder.json    who that is, and the token its commands must show
  active         flock'd (shared) by every command a driver has running here
  waiters/*.json the queue, each file flock'd by its waiter's `hold` process
  priority.json  {owner: n}; higher goes first (`novaref priority`)
  last.json      how the last holder ended

Subcommands:
  hold <json>    joins the queue, takes the lock when it is its turn and holds
                 it until the driver goes away. stdin is the link to the
                 driver: "ping" lines keep it alive, "release" ends it; end of
                 file or `silence` seconds without a word lose the lock.
                 Prints JSON lines: hello, queued, refused, acquired, pong,
                 released, lost, error.
  guard <token> <grace> -- <command>
                 FENCING: runs a shell command only if <token> holds the lock
                 now. If the lock is lost while it runs, the command gets
                 <grace> seconds to finish and is then stopped. Nobody else
                 gets the lock before it is gone. Exit 97 = refused or stopped.
  status         who holds it, the queue, the priorities
  priority [<owner> <n>|<owner> clear]
"""
from __future__ import print_function

import binascii
import contextlib
import errno
import fcntl
import json
import os
import select
import signal
import subprocess
import sys
import threading
import time

LOST_EXIT = 97
LOST_MARK = 'NOVAREF-LOCK-LOST '
POLL_S = 0.25       # queue polls, and a guard's look at its token
MUTEX_S = 10.0      # a mutex nobody should hold for more than a few ms
DRAIN_S = 25.0      # longer than any guard's grace plus KILL_S
KILL_S = 5.0        # between SIGTERM and SIGKILL

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class LockError(Exception):
    pass


class Terminated(Exception):
    pass


def new_id():
    return binascii.hexlify(os.urandom(16)).decode('ascii')


def open_rw(path):
    fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o644)
    fcntl.fcntl(fd, fcntl.F_SETFD, fcntl.fcntl(fd, fcntl.F_GETFD) | fcntl.FD_CLOEXEC)
    return fd


def try_flock(fd, kind):
    try:
        fcntl.flock(fd, kind | fcntl.LOCK_NB)
        return True
    except (IOError, OSError) as e:
        if e.errno in (errno.EWOULDBLOCK, errno.EAGAIN, errno.EACCES):
            return False
        raise


def read_json(path):
    try:
        with open(path) as f:
            return json.load(f)
    except (IOError, OSError, ValueError):
        return None


def write_json(path, obj):
    tmp = '%s.tmp-%d' % (path, os.getpid())
    with open(tmp, 'w') as f:
        f.write(json.dumps(obj, sort_keys=True) + '\n')
    os.rename(tmp, path)


def unlink(path):
    try:
        os.unlink(path)
    except OSError as e:
        if e.errno != errno.ENOENT:
            raise


def makedirs(path):
    try:
        os.makedirs(path)
    except OSError:
        if not os.path.isdir(path):
            raise


def public(rec):
    """A record as people see it (the token stays here)."""
    return None if rec is None else dict((k, v) for k, v in rec.items() if k != 'token')


def describe(rec):
    if not rec:
        return 'nobody'
    return '%s on %s (%s, since %s)' % (rec.get('owner'), rec.get('machine'), rec.get('cmd'), rec.get('start'))


class Store(object):
    """The files in ~/novaref/lock. Methods marked (m) need the mutex."""

    def __init__(self, root=ROOT):
        self.root = root
        self.dir = os.path.join(root, 'lock')
        self.waiters_dir = os.path.join(self.dir, 'waiters')
        makedirs(self.waiters_dir)

    def path(self, name):
        return os.path.join(self.dir, name)

    @contextlib.contextmanager
    def mutex(self):
        fd = open_rw(self.path('mutex'))
        try:
            until = time.time() + MUTEX_S
            while not try_flock(fd, fcntl.LOCK_EX):
                if time.time() > until:
                    raise LockError('the lock files on the old Mac are busy (mutex not free within %d s)' % MUTEX_S)
                time.sleep(0.005)
            yield
        finally:
            os.close(fd)

    def holder(self):
        """(m) The live holder's record, or None. The flock decides, so a
        record left by a process that died is nobody's."""
        fd = open_rw(self.path('held'))
        try:
            if try_flock(fd, fcntl.LOCK_SH):
                return None
        finally:
            os.close(fd)
        return read_json(self.path('holder.json')) or {'owner': '?', 'machine': '?', 'cmd': '?', 'start': '?'}

    def owns(self, token):
        """(m) (does `token` hold the lock, the current holder)"""
        rec = self.holder()
        return bool(rec and rec.get('token') == token and not rec.get('ended')), rec

    def priorities(self):
        t = read_json(self.path('priority.json'))
        return t if isinstance(t, dict) else {}

    def waiters(self, mine=None):
        """(m) Live waiters, next first: priority, then arrival. A waiter
        whose process is gone no longer holds its file's flock: swept."""
        prio = self.priorities()
        out = []
        for name in os.listdir(self.waiters_dir):
            path = os.path.join(self.waiters_dir, name)
            if not name.endswith('.json'):
                continue
            if name != mine:
                fd = open_rw(path)
                try:
                    if try_flock(fd, fcntl.LOCK_SH):
                        unlink(path)
                        continue
                finally:
                    os.close(fd)
            rec = read_json(path)
            if not isinstance(rec, dict):
                continue
            try:
                rec['priority'] = float(prio.get(rec.get('owner'), 0))
            except (TypeError, ValueError):
                rec['priority'] = 0.0
            rec['id'] = name
            out.append(rec)
        out.sort(key=lambda w: (-w['priority'], w.get('ticket', 0), w['id']))
        return out

    def drained(self):
        """(m) True when no driver's command is running here any more."""
        fd = open_rw(self.path('active'))
        try:
            return try_flock(fd, fcntl.LOCK_EX)
        finally:
            os.close(fd)


def now_iso():
    return time.strftime('%Y-%m-%dT%H:%M:%S%z')


# ------------------------------------------------------------------- hold

class Link(object):
    """stdin, the line to the driver. `wait` returns False once it is over,
    with the reason in `ended`."""

    def __init__(self, silence):
        self.silence = silence
        self.quiet = 0.0
        self.last = time.time()
        self.ended = None
        self.clean = False

    def wait(self, seconds):
        until = time.time() + seconds
        while self.ended is None:
            left = until - time.time()
            r, _, _ = select.select([0], [], [], max(0.0, min(left, 1.0)))
            t = time.time()
            # Summed, and never negative, so setting the clock back can't
            # stretch the silence.
            self.quiet += max(0.0, t - self.last)
            self.last = t
            if r:
                data = os.read(0, 4096)
                if not data:
                    self.ended = 'the driver went away (its connection closed)'
                    break
                self.quiet = 0.0
                if b'release' in data:
                    self.ended, self.clean = 'released', True
                    break
                emit({'event': 'pong'})
            elif self.quiet > self.silence:
                self.ended = 'nothing heard from the driver for %d s' % round(self.quiet)
            if t >= until:
                break
        return self.ended is None


def emit(obj):
    try:
        os.write(1, (json.dumps(obj, sort_keys=True) + '\n').encode('ascii'))
    except OSError:
        pass  # the link's other half will say so


class Hold(object):
    def __init__(self, spec):
        self.spec = spec
        self.store = Store()
        self.link = Link(float(spec.get('silence', 60)))
        self.name = '%s.json' % new_id()
        self.waiter_fd = None
        self.held_fd = None
        self.record = None

    def enqueue(self):
        path = os.path.join(self.store.waiters_dir, self.name)
        with self.store.mutex():
            tickets = [w.get('ticket', 0) for w in self.store.waiters()]
            self.waiter_fd = open_rw(path)
            fcntl.flock(self.waiter_fd, fcntl.LOCK_EX)
            rec = dict((k, self.spec.get(k)) for k in ('owner', 'machine', 'pid', 'cmd'))
            rec.update(ticket=max(tickets or [0]) + 1, enqueued=time.time(), holder_pid=os.getpid())
            os.write(self.waiter_fd, (json.dumps(rec) + '\n').encode('ascii'))

    def leave_queue(self):
        if self.waiter_fd is not None:
            unlink(os.path.join(self.store.waiters_dir, self.name))
            os.close(self.waiter_fd)
            self.waiter_fd = None

    def try_take(self):
        """(taken, holder, the waiters in front, record of a holder that died)"""
        with self.store.mutex():
            queue = self.store.waiters(mine=self.name)
            front = []
            for w in queue:
                if w['id'] == self.name:
                    break
                front.append(w)
            else:
                raise LockError('this waiter is no longer in the queue')
            if front:
                return False, self.store.holder(), front, None
            fd = open_rw(self.store.path('held'))
            try:
                if not try_flock(fd, fcntl.LOCK_EX):
                    return False, self.store.holder(), front, None
                died = read_json(self.store.path('holder.json'))
                rec = dict((k, self.spec.get(k)) for k in ('owner', 'machine', 'pid', 'cmd'))
                rec.update(token=new_id(), start=now_iso(), start_s=time.time(), holder_pid=os.getpid())
                write_json(self.store.path('holder.json'), rec)
                self.held_fd, fd = fd, None
                self.record = rec
            finally:
                if fd is not None:
                    os.close(fd)
            self.leave_queue()
            return True, rec, front, died

    def drain(self, link=None):
        """Waits until no earlier driver's command is left running."""
        until = time.time() + DRAIN_S
        while True:
            with self.store.mutex():
                if self.store.drained():
                    return True
            if time.time() > until:
                return False
            if link is None:
                time.sleep(0.05)
            elif not link.wait(0.05):
                return False

    def release_keys(self):
        """Keys a lost run left down on purpose (a `down:X` whose `up:X` was
        to come in a later command); novaref_helper.py keeps the list."""
        held = read_json(os.path.join(self.store.root, 'state', 'held_keys.json'))
        if not held or not os.path.isfile(held.get('helper') or ''):
            return
        with open(os.devnull, 'r+') as null:
            subprocess.call([sys.executable, held['helper'], 'release-held'], stdin=null, stdout=null, stderr=null,
                            close_fds=True, env=dict(os.environ, NOVAREF_LOCK_TOKEN=self.record['token']))

    def let_go(self, reason, clean):
        if self.held_fd is None:
            return
        store = self.store
        if not clean:
            # First the token stops working, then whatever still runs ends,
            # and only then can anyone else have the lock.
            with store.mutex():
                write_json(store.path('holder.json'), dict(self.record, ended=reason))
            self.drain()
            self.release_keys()
        with store.mutex():
            write_json(store.path('last.json'), dict(self.record, ended=reason, end=now_iso()))
            unlink(store.path('holder.json'))
            os.close(self.held_fd)
            self.held_fd = None

    def run(self):
        emit({'event': 'hello', 'pid': os.getpid(), 'now': now_iso()})
        self.enqueue()
        waited_from = time.time()
        wait = float(self.spec.get('wait', 0))
        said = None
        while True:
            taken, holder, front, died = self.try_take()
            if taken:
                break
            if time.time() - waited_from >= wait:
                emit({'event': 'refused', 'holder': public(holder), 'queue': [public(w) for w in front],
                      'waited_s': round(time.time() - waited_from, 1)})
                return 1
            news = (len(front), holder and holder.get('token'))
            if news != said:
                said = news
                emit({'event': 'queued', 'ahead': len(front), 'holder': public(holder)})
            if not self.link.wait(POLL_S):
                return 1
        if not self.drain(self.link):
            raise LockError(self.link.ended or 'a command of the previous driver is still running on the old Mac')
        if died:
            self.release_keys()
        retire_old_helpers(self.store.root)
        emit({'event': 'acquired', 'token': self.record['token'], 'record': public(self.record), 'after': public(died),
              'waited_s': round(time.time() - waited_from, 1)})
        while self.link.wait(1.0):
            pass
        return 0


def cmd_hold(arg):
    def on_signal(sig, _frame):
        signal.signal(sig, signal.SIG_IGN)
        raise Terminated('its lock process on the old Mac was stopped (signal %d)' % sig)
    for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
        signal.signal(sig, on_signal)
    hold = None
    try:
        hold = Hold(json.loads(arg))
        code = hold.run()
        reason, clean = hold.link.ended, hold.link.clean
    except Terminated as e:
        code, reason, clean = 1, str(e), False
    except Exception as e:  # anything unexpected frees the lock, and says why
        code, reason, clean = 1, '%s: %s' % (type(e).__name__, e), False
        emit({'event': 'error', 'error': reason})
    if hold is not None:
        hold.leave_queue()
        had = hold.held_fd is not None
        hold.let_go(reason, clean)
        if had:
            emit({'event': 'released'} if clean else {'event': 'lost', 'reason': reason})
    return code


# A novaref from before 2026-12-17 only knows the lock file on its own
# computer. Before it drives it uploads its helper to these fixed paths, unless
# the recorded sha1 is its own. So no copy finds its sha1 any more, and the
# paths are folders: the upload fails ("Is a directory") and the copy stops. One
# that was past that check already runs the folder's __main__.py.
OLD_HELPERS = ('novaref_helper.py', 'novaref_audio.py')
OLD_SHA1 = 'retired: this novaref is too old, pull main\n'
OLD_MESSAGE = '''# -*- coding: utf-8 -*-
import json
print(json.dumps({"ok": False, "error": "this novaref is too old to drive the reference Mac: the drive lock moved "
                  "onto the Mac itself (2026-12-17). Pull main, then try again."}))
raise SystemExit(1)
'''


def retire_old_helpers(root):
    """Runs under the lock, before the holder may drive."""
    for name in OLD_HELPERS:
        path = os.path.join(root, name)
        sha1 = path.replace('.py', '.sha1')
        if os.path.isdir(path) and os.path.isfile(sha1) and open(sha1).read() == OLD_SHA1:
            continue
        ps = subprocess.Popen(['ps', '-axo', 'command='], stdout=subprocess.PIPE, close_fds=True)
        if path in ps.communicate()[0].decode('utf-8', 'replace'):
            raise LockError('an older novaref (one without this lock) is driving the old Mac right now')
        with open(sha1, 'w') as f:
            f.write(OLD_SHA1)
        if os.path.isdir(path):
            continue
        stage = '%s.new-%d' % (path, os.getpid())
        makedirs(stage)
        with open(os.path.join(stage, '__main__.py'), 'w') as f:
            f.write(OLD_MESSAGE)
        backup = os.path.join(root, 'backups', 'old-helpers')
        makedirs(backup)
        for _ in range(20):
            if os.path.exists(path):
                os.rename(path, os.path.join(backup, '%s-%d' % (name, int(time.time()))))
            try:
                os.rename(stage, path)
                break
            except OSError:
                continue  # an old copy uploaded again in between
        else:
            raise LockError('could not retire %s' % path)
        with open(sha1, 'w') as f:  # in case that old copy recorded its own
            f.write(OLD_SHA1)


# ------------------------------------------------------------------ guard

def lost_message(rec, stopped):
    last = None if rec else read_json(os.path.join(ROOT, 'lock', 'last.json'))
    return LOST_MARK + json.dumps({'stopped': stopped, 'holder': public(rec), 'last': public(last)}, sort_keys=True)


def group_alive(pgid):
    try:
        os.killpg(pgid, 0)
        return True
    except OSError:
        return False  # gone, or (EPERM on macOS) only a zombie left


def stop_group(pgid):
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(pgid, sig)
        except OSError:
            return
        until = time.time() + KILL_S
        while group_alive(pgid) and time.time() < until:
            time.sleep(0.02)


def child_setup():
    os.setpgid(0, 0)
    signal.signal(signal.SIGPIPE, signal.SIG_DFL)  # python ignores it


def cmd_guard(token, grace, command):
    store = Store()
    with store.mutex():
        ok, rec = store.owns(token)
        if ok:
            # Held until this process exits: the next driver waits for it.
            active = open_rw(store.path('active'))
            if not try_flock(active, fcntl.LOCK_SH):
                raise LockError('could not register a command')
    if not ok:
        print(lost_message(rec, False), file=sys.stderr)
        return LOST_EXIT
    child = subprocess.Popen(['/bin/bash', '-c', command], close_fds=True, preexec_fn=child_setup,
                             env=dict(os.environ, NOVAREF_LOCK_TOKEN=token))
    done = threading.Event()
    stopped = []

    def watch():
        while not done.wait(POLL_S):
            try:
                with store.mutex():
                    ok, rec = store.owns(token)
            except Exception:
                ok, rec = False, None
            if ok:
                continue
            if grace > 0 and done.wait(grace):
                return
            stopped.append(rec)
            stop_group(child.pid)
            return

    watcher = threading.Thread(target=watch)
    watcher.daemon = True
    watcher.start()
    code = child.wait()
    done.set()
    watcher.join()
    if stopped:
        print(lost_message(stopped[0], True), file=sys.stderr)
        return LOST_EXIT
    return code if code >= 0 else 128 - code


# ----------------------------------------------------------------- others

def cmd_status():
    store = Store()
    with store.mutex():
        rec = store.holder()
        queue = store.waiters()
    now = time.time()
    if rec and rec.get('start_s'):
        rec['held_s'] = int(round(now - rec['start_s']))
    out = {'ok': True, 'verdict': 'held' if rec else 'free', 'record': public(rec), 'now': now_iso(),
           'priorities': store.priorities(), 'last': public(read_json(store.path('last.json'))),
           'queue': [{'owner': w.get('owner'), 'machine': w.get('machine'), 'priority': w['priority'],
                      'pid': w.get('pid'), 'waiting_s': int(round(now - w.get('enqueued', now))), 'cmd': w.get('cmd')}
                     for w in queue]}
    print(json.dumps(out, sort_keys=True))
    return 0


def cmd_priority(args):
    store = Store()
    with store.mutex():
        table = store.priorities()
        if args:
            owner = args[0].decode('utf-8') if isinstance(args[0], bytes) else args[0]
            if args[1] == 'clear':
                table.pop(owner, None)
            else:
                table[owner] = float(args[1])
            write_json(store.path('priority.json'), table)
    print(json.dumps({'ok': True, 'priorities': table}, sort_keys=True))
    return 0


def main(argv):
    cmd, args = argv[0] if argv else None, argv[1:]
    if cmd == 'hold' and len(args) == 1:
        return cmd_hold(args[0])
    if cmd == 'guard' and len(args) == 4 and args[2] == '--':
        try:
            return cmd_guard(args[0], float(args[1]), args[3])
        except LockError as e:
            print(LOST_MARK + json.dumps({'stopped': False, 'error': str(e)}), file=sys.stderr)
            return LOST_EXIT
    if cmd == 'status':
        return cmd_status()
    if cmd == 'priority' and len(args) in (0, 2):
        return cmd_priority(args)
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
