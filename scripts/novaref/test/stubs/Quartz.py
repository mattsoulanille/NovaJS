"""Just enough of PyObjC's Quartz for novaref_helper.py `keys`: every posted
key event becomes a "<code> down|up" line in $HOME/posted.txt."""
import os

kCGEventFlagMaskCommand, kCGEventFlagMaskShift, kCGEventFlagMaskAlternate, kCGEventFlagMaskControl = 1, 2, 4, 8
kCGEventSourceStateHIDSystemState = kCGHIDEventTap = 0
kCGEventLeftMouseDown, kCGEventLeftMouseUp, kCGEventLeftMouseDragged, kCGMouseButtonLeft = 1, 2, 3, 0
kCGEventRightMouseDown, kCGEventRightMouseUp, kCGEventRightMouseDragged, kCGMouseButtonRight = 4, 5, 6, 1


def CGEventSourceCreate(_state):
    return None


def CGEventCreateKeyboardEvent(_source, code, down):
    return '%d %s' % (code, 'down' if down else 'up')


def CGEventSetFlags(_event, _flags):
    pass


def CGEventPost(_tap, event):
    with open(os.path.join(os.environ['HOME'], 'posted.txt'), 'a') as f:
        f.write(event + '\n')
