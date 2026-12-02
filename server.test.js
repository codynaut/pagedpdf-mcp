// Runs the MCP server the way Claude or Cursor does (over stdio) against a stand-in for the PagedPDF API.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const KEY = 'pk_test_123';
const requests = [];
let api;
let apiUrl;
let folder;

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'pagedpdf-mcp-'));
  api = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, agent: req.headers['user-agent'], body: body && JSON.parse(body) });
      const problem = (status, code, message, headers = {}) => {
        res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
        res.end(JSON.stringify({ error: { code, message } }));
      };
      if (req.headers.authorization !== `Bearer ${KEY}`) return problem(401, 'unauthorized', 'Send your API key as: Authorization: Bearer YOUR_KEY');
      if (req.method === 'GET' && req.url === '/v1/usage') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ month: '2026-12', used: 3, limit: 50 }));
      }
      if (req.method === 'POST' && req.url === '/v1/pdf') {
        const { html } = JSON.parse(body);
        if (html.includes('QUOTA')) return problem(429, 'quota_exceeded', "You've used all 50 documents for this month.");
        const warnings = html.includes('<img') ? [{ code: 'relative_url', url: '/logo.png', message: 'This relative URL has nothing to resolve against.' }] : [];
        res.writeHead(200, {
          'Content-Type': 'application/pdf', 'X-PagedPDF-Pages': '2', 'X-PagedPDF-Used': '4', 'X-PagedPDF-Limit': '50',
          'X-PagedPDF-Warning-Count': String(warnings.length), 'X-PagedPDF-Warnings': JSON.stringify(warnings),
        });
        return res.end(Buffer.from('%PDF-1.7\nfake pdf for the test\n%%EOF'));
      }
      problem(404, 'not_found', 'Not found.');
    });
  });
  await new Promise((done) => api.listen(0, '127.0.0.1', done));
  apiUrl = `http://127.0.0.1:${api.address().port}`;
});

after(() => api.close());

async function connect(env) {
  const transport = new StdioClientTransport({ command: process.execPath, args: ['index.js'], env: { ...process.env, PAGEDPDF_KEY: '', PAGEDPDF_API_KEY: '', PAGEDPDF_API_URL: apiUrl, ...env }, stderr: 'ignore' });
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(transport);
  return client;
}
const output = (result) => result.content.map((c) => c.text).join('\n');

test('lists both tools, even without a key, so directories can read them', async () => {
  const client = await connect({});
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['check_usage', 'html_to_pdf']);
  const pdfTool = tools.find((t) => t.name === 'html_to_pdf');
  assert.ok(pdfTool.inputSchema.properties.footer);
  assert.ok(pdfTool.inputSchema.properties.output_path);
  await client.close();
});

test('saves the PDF where the agent asks and reports pages and usage', async () => {
  const client = await connect({ PAGEDPDF_KEY: KEY });
  const out = join(folder, 'nested', 'invoice.pdf');
  const result = await client.callTool({ name: 'html_to_pdf', arguments: { html: '<h1>Invoice 1042</h1>', output_path: out, footer: 'Page {page} of {pages}', format: 'Letter', margin: { top: '1in' } } });
  assert.ok(!result.isError, output(result));
  assert.match(output(result), /Saved a 2-page PDF/);
  assert.match(output(result), /Used 4 of 50/);
  assert.ok((await readFile(out)).subarray(0, 5).equals(Buffer.from('%PDF-')));
  const sent = requests.at(-1);
  assert.equal(sent.auth, `Bearer ${KEY}`);
  assert.match(sent.agent, /^pagedpdf-mcp\//);
  assert.deepEqual(sent.body, { html: '<h1>Invoice 1042</h1>', footer: 'Page {page} of {pages}', format: 'Letter', margin: { top: '1in' } });
  await client.close();
});

test('reads HTML from a file and passes warnings on to the agent', async () => {
  const client = await connect({ PAGEDPDF_KEY: KEY });
  const file = join(folder, 'page.html');
  await writeFile(file, '<img src="/logo.png"><p>Hello</p>');
  const result = await client.callTool({ name: 'html_to_pdf', arguments: { html_file: file, output_path: join(folder, 'page.pdf') } });
  assert.ok(!result.isError, output(result));
  assert.match(output(result), /1 warning/);
  assert.match(output(result), /relative_url \(\/logo\.png\)/);
  await client.close();
});

test('a missing key explains where to get a free one, without calling the API', async () => {
  const before = requests.length;
  const client = await connect({});
  const result = await client.callTool({ name: 'html_to_pdf', arguments: { html: '<p>x</p>' } });
  assert.ok(result.isError);
  assert.match(output(result), /PAGEDPDF_KEY isn't set/);
  assert.match(output(result), /pagedpdf\.com\/docs\/\?ref=mcp#get-a-key/);
  assert.equal(requests.length, before);
  await client.close();
});

test('API errors come back as tool errors with the code and what to do', async () => {
  const wrong = await connect({ PAGEDPDF_KEY: 'pk_wrong' });
  const denied = await wrong.callTool({ name: 'check_usage', arguments: {} });
  assert.ok(denied.isError);
  assert.match(output(denied), /401 unauthorized/);
  assert.match(output(denied), /free key/);
  await wrong.close();

  const client = await connect({ PAGEDPDF_KEY: KEY });
  const full = await client.callTool({ name: 'html_to_pdf', arguments: { html: 'QUOTA', output_path: join(folder, 'q.pdf') } });
  assert.ok(full.isError);
  assert.match(output(full), /429 quota_exceeded/);
  assert.match(output(full), /pricing/);
  await client.close();
});

test('asks for exactly one of html and html_file', async () => {
  const client = await connect({ PAGEDPDF_KEY: KEY });
  for (const args of [{}, { html: '<p>a</p>', html_file: 'a.html' }]) {
    const result = await client.callTool({ name: 'html_to_pdf', arguments: args });
    assert.ok(result.isError);
    assert.match(output(result), /either html or html_file/);
  }
  await client.close();
});

test('check_usage reports the month', async () => {
  const client = await connect({ PAGEDPDF_KEY: KEY });
  const result = await client.callTool({ name: 'check_usage', arguments: {} });
  assert.equal(output(result), 'The key works. 3 of 50 documents used in 2026-12 (UTC).');
  await client.close();
});
