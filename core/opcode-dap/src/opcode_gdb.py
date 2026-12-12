# Opcode's GDB helper (ADR-002): structured data for the gaps in GDB's DAP
# mode. Loaded once per session with `source`; every function prints one
# line `@@OPCODE@@<json>` that the proxy picks out of the command output.
import codecs
import json
import os
import threading
import time

import gdb

MARK = "@@OPCODE@@"


def _out(value):
    print(MARK + json.dumps(value))


def _frame(level):
    f = gdb.newest_frame()
    for _ in range(int(level)):
        older = f.older()
        if older is None:
            break
        f = older
    return f


def _is64():
    return gdb.lookup_type("void").pointer().sizeof == 8


def _uint(v, size):
    return int(v) & ((1 << (8 * size)) - 1)


EFLAGS = [
    ("CF", 0), ("PF", 2), ("AF", 4), ("ZF", 6), ("SF", 7), ("TF", 8),
    ("IF", 9), ("DF", 10), ("OF", 11),
]


def _scalar(v):
    try:
        return int(v)
    except (gdb.error, ValueError, TypeError):
        try:
            return float(v)
        except (gdb.error, ValueError, TypeError):
            return str(v)


def _register(name, v):
    t = v.type.strip_typedefs()
    size = t.sizeof
    code = t.code
    r = {"name": name, "size": size}
    if code == gdb.TYPE_CODE_UNION or code == gdb.TYPE_CODE_STRUCT:
        lanes = {}
        for field in t.fields():
            if field.name is None:
                continue
            fv = v[field.name]
            ft = fv.type.strip_typedefs()
            if ft.code == gdb.TYPE_CODE_ARRAY:
                lo, hi = ft.range()
                lanes[field.name] = [_scalar(fv[i]) for i in range(lo, hi + 1)]
            else:
                lanes[field.name] = [_scalar(fv)]
        r["kind"] = "vector"
        r["lanes"] = lanes
        raw = lanes.get("uint128") or lanes.get("v2_int128") or lanes.get("v2_int64") or []
        r["value"] = str(raw[0]) if len(raw) == 1 else " ".join(str(x) for x in raw)
        return r
    if code == gdb.TYPE_CODE_FLT:
        r["kind"] = "float"
        r["value"] = str(v)
        return r
    if code == gdb.TYPE_CODE_FLAGS:
        n = _uint(v, size)
        r["kind"] = "flags"
        r["value"] = "0x%0*x" % (size * 2, n)
        if name in ("eflags", "rflags"):
            r["flags"] = {f: (n >> bit) & 1 for f, bit in EFLAGS}
        else:
            r["text"] = str(v)
        return r
    try:
        n = _uint(v, size)
    except (gdb.error, ValueError, TypeError):
        r["kind"] = "other"
        r["value"] = str(v)
        return r
    r["kind"] = "int"
    r["value"] = "0x%0*x" % (size * 2, n)
    if code == gdb.TYPE_CODE_PTR or name in ("rip", "eip", "pc"):
        sym = _symbol(n)
        if sym:
            r["symbol"] = sym
    return r


def registers(level=0):
    """All registers of a frame, grouped (general, float, vector, system)."""
    f = _frame(level)
    arch = f.architecture()
    seen = set()
    groups = []
    for group in ("general", "float", "vector", "system"):
        regs = []
        try:
            descriptors = list(arch.registers(group))
        except (gdb.error, ValueError):
            continue
        for d in descriptors:
            if d.name in seen or not d.name:
                continue
            seen.add(d.name)
            try:
                v = f.read_register(d.name)
            except (gdb.error, ValueError):
                continue
            if v.is_optimized_out:
                continue
            regs.append(_register(d.name, v))
        if regs:
            groups.append({"group": group, "registers": regs})
    _out({"groups": groups, "pc": "0x%x" % f.pc(), "level": int(level)})


def _symbol(addr):
    try:
        text = gdb.execute("info symbol 0x%x" % addr, to_string=True).strip()
    except gdb.error:
        return None
    if not text or text.startswith("No symbol"):
        return None
    # "main + 25 in section .text" / "f in section .text of C:\x.dll"
    return text.split(" in section ")[0]


def _section(addr):
    try:
        text = gdb.execute("info symbol 0x%x" % addr, to_string=True).strip()
    except gdb.error:
        return None, None
    if " in section " not in text:
        return None, None
    rest = text.split(" in section ", 1)[1]
    if " of " in rest:
        sec, mod = rest.split(" of ", 1)
        return sec.strip(), mod.strip()
    return rest.strip(), gdb.current_progspace().filename


def _stack_bounds():
    """Thread stack [limit, base) from the TEB (`$_tlb`)."""
    try:
        tlb = int(gdb.parse_and_eval("$_tlb"))
    except gdb.error:
        return None
    ptr = 8 if _is64() else 4
    mem = gdb.selected_inferior().read_memory(tlb + ptr, ptr * 2).tobytes()
    base = int.from_bytes(mem[:ptr], "little")
    limit = int.from_bytes(mem[ptr:], "little")
    return limit, base


def region(addr):
    """What an address points into: the stack, a module section, or other memory."""
    addr = int(addr)
    out = {"address": "0x%x" % addr}
    bounds = _stack_bounds()
    if bounds and bounds[0] <= addr < bounds[1]:
        out.update(kind="stack", start="0x%x" % bounds[0], end="0x%x" % bounds[1])
    sec, mod = _section(addr)
    if sec:
        out.setdefault("kind", "module")
        out.update(section=sec, module=mod)
    sym = _symbol(addr)
    if sym:
        out["symbol"] = sym
    out.setdefault("kind", "other")
    _out(out)


def _image():
    """Runtime base and PE exception directory of the main executable."""
    # `info files` lists the executable's sections at runtime addresses (DLL
    # sections follow with " in <dll>"); the image starts at the "MZ" page
    # at or below .text.
    try:
        text = gdb.execute("info files", to_string=True)
    except gdb.error:
        return None
    start = None
    for line in text.splitlines():
        line = line.strip()
        if line.endswith(" is .text") and " in " not in line:
            start = int(line.split(" - ")[0], 16)
            break
    if start is None:
        return None
    inf = gdb.selected_inferior()
    base = None
    for k in range(0, 64):
        cand = (start & ~0xFFF) - k * 0x1000
        try:
            if inf.read_memory(cand, 2).tobytes() == b"MZ":
                base = cand
                break
        except gdb.MemoryError:
            continue
    if base is None:
        return None
    hdr = inf.read_memory(base, 0x400).tobytes()
    pe = int.from_bytes(hdr[0x3C:0x40], "little")
    opt = pe + 24
    magic = int.from_bytes(hdr[opt:opt + 2], "little")
    if magic != 0x20B:  # PE32+ only: x86 has no .pdata
        return {"base": base, "pdata": None}
    size_of_image = int.from_bytes(hdr[opt + 56:opt + 60], "little")
    dirs = opt + 112
    exc_rva = int.from_bytes(hdr[dirs + 3 * 8:dirs + 3 * 8 + 4], "little")
    exc_size = int.from_bytes(hdr[dirs + 3 * 8 + 4:dirs + 3 * 8 + 8], "little")
    entries = []
    if exc_rva and exc_size:
        data = inf.read_memory(base + exc_rva, exc_size).tobytes()
        for i in range(0, len(data) - 11, 12):
            b = int.from_bytes(data[i:i + 4], "little")
            e = int.from_bytes(data[i + 4:i + 8], "little")
            if b or e:
                entries.append((b, e))
    entries.sort()
    return {"base": base, "size": size_of_image, "pdata": entries}


def _covered(image, pc):
    if not image or image.get("pdata") is None:
        return None
    rva = pc - image["base"]
    if not (0 <= rva < image["size"]):
        return None  # another module
    lo, hi = 0, len(image["pdata"])
    while lo < hi:
        mid = (lo + hi) // 2
        b, e = image["pdata"][mid]
        if rva < b:
            hi = mid
        elif rva >= e:
            lo = mid + 1
        else:
            return True
    return False


def _info_frame(f):
    """CFA and saved-register addresses from `info frame`."""
    previous = gdb.selected_frame()
    try:
        f.select()
        text = gdb.execute("info frame", to_string=True)
    finally:
        previous.select()
    cfa = None
    saved = {}
    in_saved = False
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("Stack level") and "frame at 0x" in line:
            cfa = int(line.split("frame at ", 1)[1].split(":")[0].split()[0], 16)
        if line.startswith("Saved registers:"):
            in_saved = True
            line = line[len("Saved registers:"):].strip()
        if in_saved and "at 0x" in line:
            for part in line.rstrip(",").split(","):
                part = part.strip()
                if " at 0x" in part:
                    reg, at = part.split(" at ", 1)
                    try:
                        saved[int(at, 16)] = reg.replace("Saved registers:", "").strip()
                    except ValueError:
                        pass
    return cfa, saved


def frames(levels=64):
    """Frames with stack pointers, CFAs, saved registers and unwind coverage."""
    image = _image()
    sp_name = "rsp" if _is64() else "esp"
    out = []
    f = gdb.newest_frame()
    level = 0
    while f is not None and level < int(levels):
        pc = f.pc()
        try:
            sp = int(f.read_register(sp_name))
        except gdb.error:
            sp = None
        cfa, saved = _info_frame(f)
        out.append({
            "level": level,
            "name": f.name() or _symbol(pc) or "??",
            "pc": "0x%x" % pc,
            "sp": None if sp is None else "0x%x" % sp,
            "cfa": None if cfa is None else "0x%x" % cfa,
            "saved": {"0x%x" % a: r for a, r in saved.items()},
            "unwindInfo": _covered(image, pc),
        })
        try:
            f = f.older()
        except gdb.error:
            break
        level += 1
    return out


def frame_info(levels=64):
    _out({"frames": frames(levels), "is64": _is64()})


def stack(count=48):
    """Raw stack from the current sp, each slot annotated."""
    is64 = _is64()
    ptr = 8 if is64 else 4
    fs = frames()
    if not fs or fs[0]["sp"] is None:
        _out({"slots": [], "frames": fs})
        return
    sp = int(fs[0]["sp"], 16)
    data = gdb.selected_inferior().read_memory(sp, ptr * int(count)).tobytes()
    saved = {}
    for fr in fs:
        for a, reg in fr["saved"].items():
            saved[int(a, 16)] = (reg, fr["name"])
    slots = []
    for i in range(int(count)):
        addr = sp + i * ptr
        value = int.from_bytes(data[i * ptr:(i + 1) * ptr], "little")
        notes = []
        if addr in saved:
            reg, owner = saved[addr]
            if reg in ("rip", "eip", "pc"):
                callee_index = next((k for k, fr in enumerate(fs) if fr["name"] == owner), None)
                caller = fs[callee_index + 1]["name"] if callee_index is not None and callee_index + 1 < len(fs) else "?"
                notes.append("return address of %s → %s" % (owner, caller))
            else:
                notes.append("saved %s (%s)" % (reg, owner))
        # Win64: the 32 bytes above a return address are the callee's shadow space.
        if is64:
            for k, fr in enumerate(fs[:-1]):
                if fr["cfa"] is None:
                    continue
                cfa = int(fr["cfa"], 16)
                if cfa <= addr < cfa + 32:
                    notes.append("shadow space for %s" % fr["name"])
        owner = None
        for fr in fs:
            if fr["sp"] is not None and int(fr["sp"], 16) <= addr:
                owner = fr["name"]
        sym = _symbol(value) if value > 0x10000 else None
        slots.append({
            "address": "0x%x" % addr,
            "value": "0x%0*x" % (ptr * 2, value),
            "symbol": sym,
            "frame": owner,
            "notes": notes,
        })
    _out({"slots": slots, "frames": fs, "pointerSize": ptr})


def modules():
    """Loaded modules with their symbol status: "debug" (debug info),
    "exports" (only exported symbols) or "none"."""
    out = []
    exe = gdb.current_progspace().filename
    if exe:
        has_debug = gdb.lookup_global_symbol("main") is not None
        out.append({"path": exe, "symbols": "debug" if has_debug else "exports"})
    try:
        text = gdb.execute("info sharedlibrary", to_string=True)
    except gdb.error:
        text = ""
    for line in text.splitlines():
        parts = line.split()
        if len(parts) < 4 or not parts[0].startswith("0x"):
            continue
        # From  To  Syms-Read [(*)]  Path
        read = parts[2]
        star = parts[3] == "(*)"
        path = " ".join(parts[4:] if star else parts[3:])
        status = "none" if read != "Yes" else ("exports" if star else "debug")
        out.append({"path": path, "from": parts[0], "to": parts[1], "symbols": status})
    _out({"modules": out})


def disassembly_start(addr, limit=1024):
    """Where to start disassembling so `addr` has context: its function's
    start (GDB's DAP mode does not support negative instruction offsets)."""
    addr = int(addr)
    start = addr
    try:
        block = gdb.current_progspace().block_for_pc(addr)
        while block is not None and block.function is None:
            block = block.superblock
        if block is not None and block.function is not None:
            start = block.start
    except (gdb.error, RuntimeError):
        pass
    if start == addr:
        # Assembly without DWARF functions: "name + 12 in section .text".
        text = gdb.execute("info symbol 0x%x" % addr, to_string=True)
        head = text.split(" in section ")[0]
        if " + " in head:
            try:
                start = addr - int(head.rsplit(" + ", 1)[1])
            except ValueError:
                pass
    if addr - start > int(limit):
        start = addr
    _out({"address": "0x%x" % start, "function": addr != start})


def line_address(path, line):
    """First address of a source line (for set-next-statement)."""
    text = gdb.execute('info line -source "%s" -line %d' % (path, int(line)), to_string=True)
    if "starts at address 0x" in text:
        addr = int(text.split("starts at address ", 1)[1].split()[0], 16)
        _out({"address": "0x%x" % addr})
    elif "is at address 0x" in text:
        addr = int(text.split("is at address ", 1)[1].split()[0], 16)
        _out({"address": "0x%x" % addr})
    else:
        _out({"error": text.strip()})


# ---- program output as it is written ----
#
# In DAP mode the program writes to a pipe that GDB reads. Two things are
# between a printf and the Debug Console:
#
# - The C runtime fully buffers stdout on a pipe (4 KB blocks). When the
#   program enters main, setvbuf(_IONBF) makes stdout and stderr unbuffered.
#   It runs from the condition of an internal breakpoint that never stops, so
#   the user sees no extra stop.
# - GDB's reader takes whole lines, in text mode: a prompt or a progress
#   display without a newline never arrives (not even when the program ends),
#   "\r" turns into a new line, and a byte the ANSI code page does not know
#   ends the reader, and all output with it. So the program gets its own pipe,
#   which is read here as it fills.

_IONBF = 4  # Windows' value of _IONBF (UCRT and msvcrt)


def _stream_calls(fd):
    size_t = "unsigned long long" if _is64() else "unsigned int"
    setvbuf = "((int(*)(void*,char*,int,%s))setvbuf)" % size_t
    file_size = 48 if _is64() else 32  # sizeof(FILE) in msvcrt
    return (
        # UCRT (MSYS2 UCRT64, CLANG64): stdout is __acrt_iob_func(1).
        "%s(((void*(*)(unsigned))__acrt_iob_func)(%d), 0, %d, 0)" % (setvbuf, fd, _IONBF),
        # msvcrt (MSYS2 MINGW32/MINGW64): stdout is &_iob[1].
        "%s(((char*(*)(void))__iob_func)() + %d, 0, %d, 0)" % (setvbuf, fd * file_size, _IONBF),
    )


class _Unbuffer(gdb.Function):
    """$_opcode_unbuffer(): make stdout and stderr unbuffered; always 0."""

    def __init__(self):
        super().__init__("_opcode_unbuffer")
        self.done = False

    def invoke(self):
        if self.done:
            return 0
        self.done = True
        # A call that faults is undone instead of leaving the program inside it.
        old = gdb.parameter("unwind-on-signal")
        gdb.execute("set unwind-on-signal on", to_string=True)
        try:
            for fd in (1, 2):
                for call in _stream_calls(fd):
                    try:
                        gdb.parse_and_eval(call)
                        break
                    except gdb.error:
                        continue  # not this runtime, or no C runtime at all
        finally:
            gdb.execute("set unwind-on-signal %s" % ("on" if old else "off"), to_string=True)
        return 0


def _decode(decoder, data):
    """Program output as text: UTF-8, or the ANSI code page when it is not."""
    pending = decoder.getstate()[0]
    try:
        return decoder.decode(data)
    except UnicodeDecodeError:
        decoder.reset()
        return (pending + data).decode("mbcs", "replace")


def _thread(name, target, *args):
    from gdb.dap.startup import start_thread  # blocks GDB's signals in it

    start_thread(name, target, args)


_BURST = 0.01  # seconds; see _read_output
_END = os.urandom(16)  # written to the pipe by _drain, behind all output
_draining = threading.Event()
_drained = threading.Event()


def _read_output(fd, send):
    """Send what the program writes: at once, or 100 times a second when it
    writes without a pause (a print in a loop is not worth an event each)."""
    ready = threading.Event()
    lock = threading.Lock()
    chunks = []

    def read():
        while True:
            data = os.read(fd, 65536)
            if not data:
                return
            with lock:
                chunks.append(data)
            ready.set()

    _thread("program output reader", read)
    decoder = codecs.getincrementaldecoder("utf-8")()
    data = b""
    while True:
        ready.wait()
        ready.clear()
        with lock:
            data += b"".join(chunks)
            chunks.clear()
        ending = _draining.is_set()
        if ending:
            if _END not in data:
                continue  # it is on its way
            data = data.replace(_END, b"")
        text = _decode(decoder, data)
        if text:
            # "program" tells it from GDB's own messages, which are "stdout" too.
            send("output", {"category": "stdout", "output": text, "data": {"program": True}})
        data = b""
        if ending:
            _draining.clear()
            _drained.set()
        else:
            time.sleep(_BURST)


def _drain(event):
    """The program has ended: send the rest of its output before its end is
    reported, and before the session (and GDB with it) is closed."""
    thread = getattr(event, "inferior_thread", None)
    if thread is not None and thread.num != 1:
        return  # not the main thread, whose end comes just before "exited"
    _drained.clear()
    _draining.set()
    os.write(_output_pipe, _END)
    _drained.wait(1)


_output_pipe = None


def _take_output():
    """Give the program its own pipe. It inherits GDB's standard handles, so
    those change; GDB's own file descriptors, and its messages, do not."""
    global _output_pipe
    if _output_pipe is not None:
        return
    import ctypes
    import msvcrt
    from ctypes import wintypes

    from gdb.dap.server import send_event

    set_handle = ctypes.WinDLL("kernel32", use_last_error=True).SetStdHandle
    set_handle.argtypes = (wintypes.DWORD, wintypes.HANDLE)
    set_handle.restype = wintypes.BOOL
    rfd, wfd = os.pipe()
    os.set_inheritable(wfd, True)
    for std in (-11, -12):  # STD_OUTPUT_HANDLE, STD_ERROR_HANDLE
        if not set_handle(std & 0xFFFFFFFF, msvcrt.get_osfhandle(wfd)):
            raise ctypes.WinError(ctypes.get_last_error())
    _output_pipe = wfd
    _thread("program output", _read_output, rfd, send_event)
    gdb.events.exited.connect(_drain)
    if hasattr(gdb.events, "thread_exited"):  # GDB 14
        gdb.events.thread_exited.connect(_drain)


_unbuffer = None


def unbuffer_output():
    """Before the program runs: deliver its output as it writes it."""
    global _unbuffer
    try:
        _take_output()
    except (ImportError, OSError) as e:  # GDB's reader stays: whole lines
        gdb.write("Program output arrives by line only: %s\n" % e, gdb.STDERR)
    if _unbuffer is None:
        _unbuffer = _Unbuffer()
    _unbuffer.done = False
    try:
        bp = gdb.Breakpoint("main", internal=True)
        bp.condition = "$_opcode_unbuffer()"
        _out({"ok": True, "pending": bp.pending})
    except gdb.error as e:
        _out({"ok": False, "error": str(e)})
