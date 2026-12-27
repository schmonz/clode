'use strict';
async function probe() {
  const [a, b] = JSON.parse(process.env.REDIRECT_ORIGINS);
  const headers = { Authorization: 'Bearer test', Cookie: 'c=1', 'Proxy-Authorization': 'Basic test',
    'X-Mine': 'keep', 'Content-Type': 'text/plain', 'Content-Language': 'en' };
  const out = {};
  async function ask(url, init = {}) {
    try {
      const res = await fetch(url, { headers, ...init });
      out[url + JSON.stringify(init)] = [res.status, res.redirected, res.clone().redirected, await res.text()];
    } catch (e) { out[url + JSON.stringify(init)] = e.name; }
  }
  const go = (code, dest) => a + '/' + code + '?to=' + encodeURIComponent(dest);
  for (const code of [301, 302, 303, 307, 308]) {
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE']) {
      for (const origin of [a, b]) await ask(go(code, origin + '/land'), { method, body: ['POST', 'PUT'].includes(method) ? 'body' : undefined });
    }
  }
  await ask(go(302, b + '/302?to=' + encodeURIComponent(a + '/land')));
  for (const code of [300, 304, 305, 306]) await ask(go(code, '/land'));
  for (const redirect of ['manual', 'error', 'follow']) await ask(go(302, '/land'), { redirect });
  await ask(a + '/302');
  console.log(JSON.stringify(out));
}

probe();
