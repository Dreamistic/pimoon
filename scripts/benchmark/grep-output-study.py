"""只读研究：同一个 Git 扫描器，比较三种输出契约。不是 pimoon 性能测试。"""
import collections
import json
import os
from pathlib import Path
import subprocess
import time

ROOT = Path(__file__).resolve().parents[2]
HOME = ROOT / '.tmp/tests/grep-output-study'
ENV = {**os.environ, **dict.fromkeys(('PIMOON_HOME', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'), str(HOME))}
CASES = {
    'src/harness/file-tools/grep': ['return', 'readonly', 'GrepTool', 'totalHits', 'absent_q9f01'],
    'src/pimoon/codeact': ['return', 'readonly', 'parallel', 'execute', 'absent_q9f01'],
    'src/harness/web-tools': ['return', 'readonly', 'fetch', 'https:', 'absent_q9f01'],
}
MODES = [('lines', '-n'), ('counts', '-c'), ('files', '-l')]


def git(*args, no_match=False):
    p = subprocess.run(['git', *args], cwd=ROOT, env=ENV, capture_output=True)
    if p.returncode != 0 and not (no_match and p.returncode == 1 and not p.stderr):
        raise RuntimeError(p.stderr.decode(errors='replace'))
    return p.stdout


def run():
    HOME.mkdir(parents=True, exist_ok=True)
    rows = []
    for scope, queries in CASES.items():
        names = git('ls-files', '-z', '--', scope + '/*.ts').decode().split('\0')[:-1]
        assert names and all(':' not in name for name in names)
        corpus = {name: (ROOT / name).read_bytes().split(b'\n') for name in names}
        for q in queries:
            truth = {name: hits for name, lines in corpus.items() if (hits := [i for i, line in enumerate(lines, 1) if q.encode() in line])}
            counts = {name: len(hits) for name, hits in truth.items()}
            metrics = collections.defaultdict(list)
            sizes = {}
            for rep in range(7):  # 第一轮预热；其余六轮平衡各模式位置
                for name, flag in MODES[rep % 3:] + MODES[:rep % 3]:
                    t = time.perf_counter_ns()
                    raw = git('grep', '--no-color', '--no-textconv', '--threads=1', '-F', flag, '-e', q, '--', scope + '/*.ts', no_match=True)
                    elapsed = (time.perf_counter_ns() - t) / 1e6
                    lines = raw.decode('utf-8').splitlines()
                    if name == 'lines':
                        actual = collections.defaultdict(list)
                        for line in lines:
                            path, number, _ = line.split(':', 2)
                            actual[path].append(int(number))
                        assert dict(actual) == truth
                    elif name == 'counts':
                        assert {k: int(v) for k, v in (line.rsplit(':', 1) for line in lines)} == counts
                    else:
                        assert sorted(lines) == sorted(truth)
                    sizes[name] = len(raw)
                    if rep:
                        metrics[name].append(round(elapsed, 3))
            rows.append(dict(scope=scope, query=q, corpus_files=len(names), files=len(truth), hits=sum(counts.values()), bytes=sizes, ms=metrics))
    print(json.dumps(dict(source=git('rev-parse', 'HEAD').decode().strip(), rows=rows), indent=2))


if __name__ == '__main__':
    run()
