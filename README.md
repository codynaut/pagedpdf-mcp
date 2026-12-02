# PagedPDF MCP server

Lets Claude, Cursor, VS Code and other MCP clients turn HTML into a PDF file. The agent writes the HTML, calls `html_to_pdf`, and gets back the path of the saved PDF along with the page count and anything that failed to load.

It uses the [PagedPDF API](https://pagedpdf.com/?ref=mcp-readme), which prints with current Chrome and fixes the usual print problems by default: table rows stay whole, table headers repeat on every page, and page numbers take one `footer` option. You don't install Chrome or Puppeteer.

## Get a key

The free plan makes 50 PDFs a month with no card and no watermark. Get a key at [pagedpdf.com/docs](https://pagedpdf.com/docs/?ref=mcp-readme#get-a-key).

## Install

### Claude Code

```bash
claude mcp add pagedpdf -e PAGEDPDF_KEY=your_key -- npx -y pagedpdf-mcp
```

### Claude Desktop

Add this to `claude_desktop_config.json`, then restart Claude:

```json
{
  "mcpServers": {
    "pagedpdf": {
      "command": "npx",
      "args": ["-y", "pagedpdf-mcp"],
      "env": { "PAGEDPDF_KEY": "your_key" }
    }
  }
}
```

### Cursor

Use the same JSON in `.cursor/mcp.json` in your project, or in `~/.cursor/mcp.json` for every project.

### VS Code

Add this to `.vscode/mcp.json`:

```json
{
  "servers": {
    "pagedpdf": {
      "command": "npx",
      "args": ["-y", "pagedpdf-mcp"],
      "env": { "PAGEDPDF_KEY": "your_key" }
    }
  }
}
```

On Windows, if the server doesn't start, change the command to `"cmd"` and the args to `["/c", "npx", "-y", "pagedpdf-mcp"]`.

## Tools

### html_to_pdf

| Input | What it does |
|---|---|
| `html` | The HTML document. Use this or `html_file`. |
| `html_file` | Path to a local `.html` file, instead of `html`. |
| `output_path` | Where to save the PDF. Defaults to a new file in your Downloads folder. |
| `base_url` | Relative image and font URLs resolve against this. |
| `format` | `A3`, `A4` (default), `A5`, `Legal`, `Letter` or `Tabloid`. |
| `landscape` | Turns the page sideways. |
| `margin` | One length such as `"15mm"`, `0`, or an object with `top`, `right`, `bottom` and `left`. |
| `header`, `footer` | Plain text on every page. `{page}` and `{pages}` become the page number and total. |
| `javascript` | Runs the page's scripts first. Off by default, so pages that build their content with JavaScript need it. |
| `table_fixes` | Keeps table rows whole and repeats headers. On by default. |

### check_usage

Checks that the key works and shows how many documents it has made this month.

## Things to ask for

- "Make a PDF invoice for order 1042 with 'Page 1 of N' in the footer and save it as invoice-1042.pdf."
- "Turn report.html into a landscape Letter PDF."
- "Print this table so the rows don't split across pages."

## Good to know

- The key stays in the server's environment, so the model never sees it.
- Your HTML is sent to api.pagedpdf.com to be printed. The [privacy page](https://pagedpdf.com/privacy/?ref=mcp-readme) says what's stored.
- The full API docs are at [pagedpdf.com/docs](https://pagedpdf.com/docs/?ref=mcp-readme).

## License

MIT
