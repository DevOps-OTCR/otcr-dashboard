import { ConfigService } from '@nestjs/config';
import { MicrosoftGraphService } from './microsoft-graph.service';

const ref = { itemId: 'item', driveId: 'drive', eTag: '"opaque,7"', directDownload: false };

describe('Microsoft Graph trust boundaries', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;
  let graph: MicrosoftGraphService;
  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock;
    graph = new MicrosoftGraphService({ get: (name: string) => ({
      MSGRAPH_CLIENT_ID: 'test-client', MSGRAPH_TENANT_ID: 'test-tenant', MSGRAPH_CLIENT_SECRET: 'test-only-secret',
    })[name] } as unknown as ConfigService);
  });
  afterEach(() => { global.fetch = originalFetch; });
  const token = () => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'test-token' })));

  it.each(['http://tenant.sharepoint.com/deck.pptx', 'https://localhost/private.pptx',
    'https://tenant.sharepoint.com.attacker.test/deck.pptx', 'https://user@tenant.sharepoint.com/deck.pptx'])('rejects unsafe link %s without fetching', async (url) => {
    await expect(graph.resolveLink(url)).rejects.toThrow('HTTPS OneDrive');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('preserves the complete opaque eTag without stripping quotes', async () => {
    token();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ id: 'item', parentReference: { driveId: 'drive' }, eTag: ref.eTag })));
    expect((await graph.resolveLink('https://tenant.sharepoint.com/deck')).eTag).toBe(ref.eTag);
  });

  describe('preview links', () => {
    const SECRET = 'https://tenant.sharepoint.com/_layouts/15/embed.aspx?access_token=synthetic-secret';
    const answer = (body: unknown, status = 200) => { token(); fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status })); };

    it('asks Graph for a view-only link to the exact file', async () => {
      answer({ getUrl: SECRET });
      expect(await graph.createPreviewLink(ref)).toBe(SECRET);
      expect(fetchMock.mock.calls[1][0]).toBe('https://graph.microsoft.com/v1.0/drives/drive/items/item/preview');
      expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: 'POST', body: '{}', redirect: 'error' });
    });

    it.each(['https://evil.test/embed', 'https://sharepoint.com.evil.test/x', 'http://tenant.sharepoint.com/x', 'https://u@tenant.sharepoint.com/x',
      'https://tenant.sharepoint.com:8443/x', 'javascript:alert(1)', '', undefined])('refuses to hand over %s', async (getUrl) => {
      answer({ getUrl });
      await expect(graph.createPreviewLink(ref)).rejects.toThrow('unexpected preview link');
    });

    it.each([[401, 'AUTH_FAILED'], [403, 'FORBIDDEN'], [404, 'NOT_FOUND'], [500, 'UNKNOWN']])('maps HTTP %i without including the response', async (status, code) => {
      answer({ error: { message: SECRET } }, status);
      const error = await graph.createPreviewLink(ref).catch((reason) => reason);
      expect(error).toMatchObject({ code });
      expect(`${error.message} ${error.stack}`).not.toContain('synthetic-secret');
    });

    it('sends nothing after the request is cancelled', async () => {
      token();
      const controller = new AbortController();
      controller.abort();
      await expect(graph.createPreviewLink(ref, controller.signal)).rejects.toThrow();
      expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/preview'))).toBe(false);
    });
  });

  it('reads the current version of the same file, not of whatever the link points to now', async () => {
    token();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ eTag: '"opaque,8"' })));
    expect(await graph.currentETag(ref)).toBe('"opaque,8"');
    expect(fetchMock.mock.calls[1][0]).toBe('https://graph.microsoft.com/v1.0/drives/drive/items/item?$select=eTag');
    fetchMock.mockResolvedValueOnce(new Response('{}'));
    await expect(graph.currentETag(ref)).rejects.toThrow('incomplete file reference');
  });

  it.each(['', '*', '"different"'])('rejects invalid write precondition %s without an upload', async (etag) => {
    expect((await graph.uploadPptx(ref, Buffer.from('pptx'), etag)).status).toBe(412);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the exact reviewed eTag and honors an upload precondition failure', async () => {
    token();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 412 }));
    expect(await graph.uploadPptx(ref, Buffer.from('pptx'), ref.eTag)).toEqual({ status: 412 });
    expect(fetchMock.mock.calls[1][1].headers['If-Match']).toBe(ref.eTag);
    expect(fetchMock.mock.calls[1][1].redirect).toBe('error');
  });

  it('bounds remote download size before buffering', async () => {
    token();
    fetchMock.mockResolvedValueOnce(new Response('large', { headers: { 'Content-Length': String(26 * 1024 * 1024) } }));
    await expect(graph.downloadPptx(ref)).rejects.toThrow('25 MB');
  });

  it('does not return remote Graph error bodies', async () => {
    token();
    fetchMock.mockResolvedValueOnce(new Response('sensitive remote diagnostic', { status: 500 }));
    const error = await graph.resolveLink('https://tenant.sharepoint.com/deck').catch((failure: Error) => failure);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('HTTP 500');
    expect((error as Error).message).not.toContain('sensitive');
  });
});
