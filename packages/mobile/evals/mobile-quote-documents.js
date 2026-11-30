/* Runs inside the installed app’s WebView on both mobile platforms. */
async function checkOfflineQuote(documentModule) {
  const host = window.__GEZEL__;
  async function request(path, init) {
    const response = await host.fetch(host.baseUrl + path, {
      ...init,
      headers: { Authorization: `Bearer ${host.token}`, ...init?.headers },
    });
    if (!response.ok) throw Error(await response.text());
    return response;
  }
  async function api(path, body) {
    const response = await request(
      path,
      body && {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    );
    const result = await response.json();
    if (result.error) throw Error(result.error);
    return result;
  }
  const { items } = await api('/api/catalog/project-type');
  const type = items.find((item) => item.manifest.id === 'quotes-and-bids');
  if (!type || type.unavailableReason) throw Error('Quotes & Bids is unavailable.');
  const { project } = await api('/api/projects/typed', {
    name: `Mobile estimate ${crypto.randomUUID()}`,
    projectType: { typeId: 'quotes-and-bids' },
  });
  const base = `/api/projects/${project.id}`;
  await api(`${base}/page-invoke`, {
    tool: 'page_start_quote',
    input: { title: 'Café lighting', client: 'Harbor Café' },
  });
  await api(`${base}/page-invoke`, {
    tool: 'page_add_quote_line',
    input: { id: 'q-1', description: 'Lighting fixtures', kind: 'materials', qty: 2, rate: 87.5 },
  });
  const { content } = await api(`${base}/workspace/read?path=quotes.json`);
  const quote = JSON.parse(content).records[0];
  const printed = await api(`${base}/scripts/run`, {
    name: 'quote-store',
    input: { action: 'show', id: 'q-1' },
  });
  const { createDocumentTools } = await import(
    new URL(`/assets/${documentModule}`, location.href).href
  );
  const docs = createDocumentTools({
    async writeFileBytes(area, id, path, bytes) {
      await request(`/api/projects/${id}/${area}/raw?path=${encodeURIComponent(path)}`, {
        method: 'PUT',
        body: bytes,
      });
    },
    async readFileBytes(area, id, path) {
      const response = await request(
        `/api/projects/${id}/${area}/read?raw=1&path=${encodeURIComponent(path)}`,
      );
      return new Uint8Array(await response.arrayBuffer());
    },
  });
  const grants = new Set(['read_artifact', 'write_artifact']);
  const run = (name, args) =>
    docs.run(name, args, { projectId: project.id, id: 'estimate' }, grants);
  const { results } = await run('convert_document', {
    source: { kind: 'markdown', markdown: printed.output.summary },
    targets: [{ format: 'pdf' }, { format: 'docx' }],
  });
  for (const { artifact } of results) {
    const path = `estimates/lighting.${artifact.format}`;
    await run('save_artifact', {
      artifactUri: artifact.uri,
      destination: { rootId: 'artifacts', path },
    });
    const result = await run('inspect_document', {
      source: { kind: 'file', rootId: 'artifacts', path },
    });
    if (result.sourceSha256 !== artifact.sha256 || !JSON.stringify(result.items).includes('175.00'))
      throw Error(`Could not reopen the saved ${artifact.format} estimate.`);
  }
  return { status: quote.status, total: quote.fields.totalCents };
}
