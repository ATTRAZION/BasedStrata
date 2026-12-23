// A tiny fake language server for the LSP client test: answers initialize, reports one error for every line that contains ERR.
let buf = Buffer.alloc(0);
const send = obj => {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
};
process.stdin.on('data', chunk => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    const end = buf.indexOf('\r\n\r\n');
    if (end < 0) return;
    const header = buf.subarray(0, end).toString('utf8');
    const m = /content-length:\s*(\d+)/i.exec(header);
    if (!m) { buf = buf.subarray(end + 4); continue; }
    const length = Number(m[1]);
    if (buf.length < end + 4 + length) return;
    const msg = JSON.parse(buf.subarray(end + 4, end + 4 + length).toString('utf8'));
    buf = buf.subarray(end + 4 + length);
    if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { textDocumentSync: 1 } } });
    else if (msg.method === 'textDocument/didOpen') {
      const td = msg.params.textDocument;
      const diagnostics = [];
      td.text.split(/\r?\n/).forEach((line, index) => {
        if (line.includes('ERR')) diagnostics.push({ range: { start: { line: index, character: 0 }, end: { line: index, character: 3 } }, severity: 1, source: 'fake-lsp', message: 'Found ERR' });
      });
      send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: td.uri, diagnostics } });
    } else if (msg.method === 'shutdown') send({ jsonrpc: '2.0', id: msg.id, result: null });
    else if (msg.method === 'exit') process.exit(0);
  }
});
setTimeout(() => process.exit(0), 15000);
