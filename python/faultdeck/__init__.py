"""Capture operational metadata. Raw prompts, exceptions and tool results stay local to the caller."""

import inspect
import json
import os
import random
import time
import uuid
import warnings
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
from pathlib import Path

_current = ContextVar("faultdeck", default=None)
_fields = {
    "kind",
    "key",
    "signature",
    "operation",
    "target",
    "effect",
    "committed",
    "code",
    "status",
    "model",
    "tokens",
    "cost",
    "schemaValid",
    "write",
    "reconciled",
    "passed",
    "budget",
    "required",
    "review",
    "authorized",
}

_numbers = {"tokens", "cost"}
_flags = {
    "committed",
    "schemaValid",
    "write",
    "reconciled",
    "passed",
    "budget",
    "required",
    "review",
    "authorized",
}


def _typed(key, value):
    """Keep only values the analyzer accepts, so one bad label cannot spoil a trace file."""
    if key in _flags:
        return isinstance(value, bool)
    if key in _numbers:
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    return isinstance(value, str)


def _timeout(exc):
    """Recognize optional clients through their exception bases, without importing them."""
    for _ in range(6):
        if isinstance(exc, TimeoutError):
            return True
        for cls in type(exc).__mro__:
            if (cls.__module__.split(".")[0], cls.__name__) in {
                ("requests", "Timeout"),
                ("httpx", "TimeoutException"),
                ("urllib3", "TimeoutError"),
                ("httpcore", "TimeoutException"),
            }:
                return True
        if exc.__cause__ is None:
            return False
        exc = exc.__cause__
    return False


def _dropped(exc):
    """A connection closed mid-request. The write may already be committed."""
    for _ in range(6):
        if isinstance(exc, (ConnectionResetError, BrokenPipeError, ConnectionAbortedError)):
            return True
        for cls in type(exc).__mro__:
            if (cls.__module__.split(".")[0], cls.__name__) in {
                ("urllib3", "ProtocolError"),
                ("httpx", "ReadError"),
                ("httpx", "RemoteProtocolError"),
                ("httpcore", "ReadError"),
                ("httpcore", "RemoteProtocolError"),
            }:
                return True
        exc = exc.__cause__ or exc.__context__
        if exc is None:
            return False
    return False


@contextmanager
def span(name, **meta):
    """Record a tool boundary, with an optional downstream receipt added inside the block."""
    state = _current.get()
    if state is None:
        yield {}
        return
    events, parent = state
    entry = {
        "id": str(len(events) + 1),
        "parent": parent,
        "name": name,
        "at": time.time_ns() // 1000000,
    }
    events.append(entry)
    token = _current.set((events, entry["id"]))
    start = time.perf_counter()
    try:
        yield meta
        meta.setdefault("status", "ok")
    except BaseException as exc:
        if _timeout(exc):
            meta["status"] = "timeout"
        elif meta.get("write") is True and _dropped(exc):
            meta["status"] = "unknown"
        else:
            meta["status"] = "error"
        raise
    finally:
        entry.update({k: v for k, v in meta.items() if k in _fields and _typed(k, v)})
        entry["ms"] = (time.perf_counter() - start) * 1000
        _current.reset(token)


def check(name, passed):
    """Attach an application-owned assertion without storing the underlying data."""
    with span(name, kind="check", passed=passed):
        pass


def _append(file, trace):
    path = Path(file)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    data = (json.dumps(trace, allow_nan=False) + "\n").encode()
    fd = os.open(path, os.O_APPEND | os.O_CREAT | os.O_WRONLY, 0o600)
    try:
        if os.write(fd, data) != len(data):
            raise OSError("Incomplete trace write")
    finally:
        os.close(fd)


@contextmanager
def _record(workflow, file, version, case_id, sample_rate):
    if random.random() >= sample_rate:
        yield
        return
    events = []
    token = _current.set((events, None))
    try:
        with span(workflow, kind="agent"):
            yield
    finally:
        _current.reset(token)
        trace = {
            "traceId": str(uuid.uuid4()),
            "workflow": workflow,
            "version": version,
            "caseId": case_id,
            "spans": events,
            "ms": events[0]["ms"],
        }
        if any("cost" in e for e in events):
            trace["cost"] = sum(
                e["cost"] for e in events if isinstance(e.get("cost"), (int, float))
            )
        try:
            _append(file, trace)
        except (ValueError, TypeError, OSError):
            warnings.warn("Faultdeck could not save this trace", RuntimeWarning, stacklevel=2)


def observe(
    workflow=None,
    *,
    file=".faultdeck/traces.jsonl",
    version="unknown",
    case_id=None,
    sample_rate=1.0,
):
    """Wrap sync or async functions, preserving return values and exceptions."""
    if not 0 <= sample_rate <= 1:
        raise ValueError("sample_rate must be in [0,1]")

    def wrap(fn):
        args = (workflow or fn.__name__, file, version, case_id, sample_rate)

        @wraps(fn)
        async def asynchronous(*a, **kw):
            with _record(*args):
                return await fn(*a, **kw)

        @wraps(fn)
        def synchronous(*a, **kw):
            with _record(*args):
                return fn(*a, **kw)

        return asynchronous if inspect.iscoroutinefunction(fn) else synchronous

    return wrap
