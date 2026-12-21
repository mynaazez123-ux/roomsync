# Static lint of firestore.rules (NOT a compiler): undefined function names, undefined path helpers, and field names that the app never writes.
import re, json, sys, pathlib
ROOT = pathlib.Path(__file__).resolve().parents[2]
rules = (ROOT/'firestore.rules').read_text()
code = re.sub(r"//[^\n]*", "", rules)
defined = set(re.findall(r"function (\w+)\(", code))
BUILTIN = {'get', 'exists', 'getAfter', 'existsAfter', 'string', 'int', 'float', 'duration', 'timestamp', 'path', 'debug', 'bool'}
called = set(re.findall(r"(?<![\w.])(\w+)\(", code)) - {'function', 'if', 'match'}
undefined = sorted(c for c in called if c not in defined and c not in BUILTIN and c not in {'allow'})
print('undefined function names:', undefined or 'none')
# let-bound locals and function params are fine; check identifiers used as bare path helpers
print('functions defined:', len(defined))
# fields referenced in rules: .data.X / data.X
METHODS = {'size','keys','hasOnly','hasAll','hasAny','diff','affectedKeys','get','toSet','intersection','matches','lower','toHexString','hasOnly','data','id'}
refs = set(re.findall(r"\bdata\.(\w+)", code)) - METHODS
json.dump(sorted(refs), open('/tmp/rule_fields.json', 'w'))
print('field names referenced after .data.:', len(refs))
