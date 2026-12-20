// Redact known credential fields before truncation and persistent logging.
const HIDDEN = '[скрыто]';
const SECRET_KEY = '(?:password|passwd|(?:access|refresh|session|device|auth)[_-]?token|token|(?:session|activation|device|client)[_-]?secret|secret|(?:x[_-]?)?api[_-]?key|device[_-]?key|x[_-]device[_-]activation[_-]secret|mira_tv_device_session|mira_tv_session|authorization|proxy[_-]authorization|cookie|set[_-]cookie)';
const QUOTED_VALUE = /(?:"(?:\\[^\r\n]|[^"\\\r\n])*(?:"|\\?(?=\r?\n|$))|'(?:\\[^\r\n]|[^'\\\r\n])*(?:'|\\?(?=\r?\n|$)))/.source;
const JSON_SECRET = new RegExp(`(["']${SECRET_KEY}["']\\s*:\\s*)(${QUOTED_VALUE}|[^,}\\s]+)`, 'gi');
const TEXT_SECRET = new RegExp(`(\\b${SECRET_KEY}\\s*[:=]\\s*)(${QUOTED_VALUE}|[^\\s,;&}]+)`, 'gi');
const QUERY_SECRET = new RegExp(`([?&](?:${SECRET_KEY}|key|code|session)\\s*=)[^&\\s#]+`, 'gi');

export function redactDiagnosticText(value, max) {
  return String(value ?? '')
    .trim()
    .replace(JSON_SECRET, '$1"' + HIDDEN + '"')
    .replace(/((?:^|[ \t,;])(?:authorization|proxy-authorization|cookie|set-cookie)[ \t]*[:=][ \t]*)[^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*/gim, '$1' + HIDDEN)
    .replace(/(Bearer\s+)[^\s,;"'<>]+/gi, '$1' + HIDDEN)
    .replace(QUERY_SECRET, '$1' + HIDDEN)
    .replace(TEXT_SECRET, '$1' + HIDDEN)
    .slice(0, max);
}
