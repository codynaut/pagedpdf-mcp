#!/usr/bin/env node
// MCP server for PagedPDF. It gives an AI agent two tools: html_to_pdf, which sends HTML to the PagedPDF API and saves
// the PDF to a file, and check_usage. The API key comes from the PAGEDPDF_KEY environment variable and never reaches the model.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as z from 'zod';

const VERSION = '0.1.0';
const API = (process.env.PAGEDPDF_API_URL || 'https://api.pagedpdf.com').replace(/\/+$/, '');
const KEY_HELP = 'Get a free key (50 PDFs a month, no card) at https://pagedpdf.com/docs/?ref=mcp#get-a-key, then set it as PAGEDPDF_KEY in this MCP server\'s environment.';
const TIMEOUT_MS = 90_000;

const key = () => (process.env.PAGEDPDF_KEY || process.env.PAGEDPDF_API_KEY || '').trim();
const text = (message) => ({ content: [{ type: 'text', text: message }] });
const failure = (message) => ({ ...text(message), isError: true });

async function call(path, init = {}) {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${key()}`, 'User-Agent': `pagedpdf-mcp/${VERSION}`, ...init.headers },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.ok) return response;
  let error = {};
  try {
    ({ error = {} } = await response.json());
  } catch { /* not JSON */ }
  const code = error.code || `http_${response.status}`;
  if (code === 'unauthorized') throw new Error(`PagedPDF error 401 unauthorized: the key in PAGEDPDF_KEY was rejected. ${KEY_HELP}`);
  const help = code === 'quota_exceeded' ? ' Upgrade at https://pagedpdf.com/pricing/?ref=mcp or wait until the 1st (UTC).' : '';
  const retry = response.headers.get('Retry-After');
  throw new Error(`PagedPDF error ${response.status} ${code}: ${error.message || response.statusText}${retry ? ` Retry after ${retry} seconds.` : ''}${help}`);
}

// Where to save when the agent doesn't say: the Downloads folder if there is one, otherwise the temp folder.
function defaultPath() {
  const downloads = join(homedir(), 'Downloads');
  const folder = existsSync(downloads) ? downloads : tmpdir();
  return join(folder, `pagedpdf-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.pdf`);
}

const length = z.string().regex(/^\d+(\.\d+)?(mm|cm|in|px)$/, 'A length such as "15mm" or "1in"');

const server = new McpServer({ name: 'pagedpdf', version: VERSION });

server.registerTool('html_to_pdf', {
  title: 'HTML to PDF',
  description: 'Turns HTML into a PDF file with PagedPDF and saves it to disk. It prints with current Chrome, keeps table rows whole, repeats table headers on every page, and reports fonts or images that failed to load. Pass the HTML inline or as a path to an .html file. Scripts are off unless javascript is true, so pages that build their content with JavaScript need it. Relative image and font URLs need base_url.',
  inputSchema: {
    html: z.string().optional().describe('The HTML document. Use this or html_file.'),
    html_file: z.string().optional().describe('Path to a local .html file to convert, instead of html.'),
    output_path: z.string().optional().describe('Where to save the PDF, such as "invoice.pdf" or an absolute path. Defaults to a new file in the Downloads folder.'),
    base_url: z.string().url().optional().describe('Relative URLs in the HTML resolve against this, for example "https://www.example.com/".'),
    format: z.enum(['A3', 'A4', 'A5', 'Legal', 'Letter', 'Tabloid']).optional().describe('Paper size. Default A4. A CSS @page size wins.'),
    landscape: z.boolean().optional().describe('Turn the page sideways.'),
    margin: z.union([length, z.literal(0), z.object({ top: length.optional(), right: length.optional(), bottom: length.optional(), left: length.optional() })]).optional()
      .describe('One length for every side, 0 for no margins, or an object with top, right, bottom and left. Default 15mm top and bottom, 12mm sides.'),
    header: z.string().max(500).optional().describe('Plain text at the top of each page. {page} and {pages} become the page number and total.'),
    footer: z.string().max(500).optional().describe('Plain text at the bottom of each page, such as "Page {page} of {pages}".'),
    javascript: z.boolean().optional().describe('Run the page\'s scripts first, waiting up to 3 seconds for the network to go quiet.'),
    table_fixes: z.boolean().optional().describe('Keep table rows whole and repeat headers on every page. Default true.'),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
}, async ({ html, html_file, output_path, ...options }) => {
  if (!key()) return failure(`PAGEDPDF_KEY isn't set. ${KEY_HELP}`);
  if (!html === !html_file) return failure('Pass either html or html_file, not both and not neither.');
  try {
    const source = html ?? await readFile(resolve(html_file), 'utf8');
    const response = await call('/v1/pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ html: source, ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) }),
    });
    const pdf = Buffer.from(await response.arrayBuffer());
    const out = resolve(output_path || defaultPath());
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, pdf);

    const pages = response.headers.get('X-PagedPDF-Pages');
    const used = response.headers.get('X-PagedPDF-Used');
    const limit = response.headers.get('X-PagedPDF-Limit');
    const lines = [`Saved a ${pages ? `${pages}-page ` : ''}PDF (${Math.max(1, Math.round(pdf.length / 1024))} KB) to ${out}`];
    if (used && limit) lines.push(`Used ${used} of ${limit} documents this month.`);
    const count = Number(response.headers.get('X-PagedPDF-Warning-Count') || 0);
    if (count) {
      let warnings = [];
      try { warnings = JSON.parse(response.headers.get('X-PagedPDF-Warnings') || '[]'); } catch { /* keep the count */ }
      lines.push(`${count} warning${count === 1 ? '' : 's'}: something didn't load, so the PDF may be missing it.`);
      for (const w of warnings) lines.push(`- ${w.code}${w.url ? ` (${w.url})` : ''}: ${w.message}`);
    }
    return text(lines.join('\n'));
  } catch (error) {
    return failure(error.name === 'TimeoutError' ? `PagedPDF didn't answer within ${TIMEOUT_MS / 1000} seconds. Try again.` : error.message);
  }
});

server.registerTool('check_usage', {
  title: 'Check PagedPDF usage',
  description: 'Checks that the PagedPDF key works and shows how many documents it has made this month, without making a PDF.',
  inputSchema: {},
  annotations: { readOnlyHint: true, openWorldHint: true },
}, async () => {
  if (!key()) return failure(`PAGEDPDF_KEY isn't set. ${KEY_HELP}`);
  try {
    const { month, used, limit } = await (await call('/v1/usage')).json();
    return text(`The key works. ${used} of ${limit} documents used in ${month} (UTC).`);
  } catch (error) {
    return failure(error.message);
  }
});

await server.connect(new StdioServerTransport());
