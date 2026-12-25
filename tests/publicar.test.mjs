import { test } from 'node:test';
import assert from 'node:assert/strict';
import { elegir, leerPosts, cliente, publicarUno, hoyEnBuenosAires } from '../scripts/publicar.mjs';

const posts = leerPosts();

test('cada post tiene texto y alt, y la fecha coincide con el nombre', () => {
  assert.ok(posts.length);
  for (const p of posts) {
    assert.ok(p.caption && p.caption.length <= 2200, p.id);
    assert.ok(p.alt && p.alt.length <= 1000, p.id);
    assert.equal(new Date(p.fecha + 'T12:00:00Z').getUTCDay(), 2, `${p.id} no cae martes`);
  }
});
test('no publica antes de la fecha ni repite', () => {
  const cola = [{ id: '2027-01-05a', fecha: '2027-01-05' }, { id: '2027-01-12', fecha: '2027-01-12' }];
  assert.equal(elegir(cola, [], '2027-01-04', 3).tanda.length, 0);
  assert.deepEqual(elegir(cola, [], '2027-01-12', 1).tanda.map((p) => p.id), ['2027-01-05a']);
  assert.deepEqual(elegir(cola, [{ id: '2027-01-05a' }], '2027-01-12', 5).tanda.map((p) => p.id), ['2027-01-12']);
});
test('en la corrida semanal salen juntos los de una misma fecha', () => {
  const p = (id) => ({ id, fecha: id.slice(0, 10) });
  const cola = [p('2027-01-05a'), p('2027-01-05b'), p('2027-01-05c'), p('2027-01-12')];
  assert.equal(elegir(cola, [], '2027-01-05', 0).tanda.length, 3);
  assert.equal(elegir(cola, [], '2027-01-12', 0).tanda.length, 3);
  assert.deepEqual(elegir(cola, cola.slice(0, 3), '2027-01-12', 0).tanda.map((x) => x.id), ['2027-01-12']);
  assert.equal(elegir(cola, [], '2027-01-04', 0).tanda.length, 0);
});
test('la fecha se calcula en hora de Buenos Aires', () => {
  assert.equal(hoyEnBuenosAires(new Date('2027-01-06T02:00:00Z')), '2027-01-05');
});
test('publica: contenedor, espera y media_publish', async () => {
  const llamadas = []; let vueltas = 0;
  const fetch = async (url, o) => {
    llamadas.push(`${o.method} ${url.origin}${url.pathname}`);
    const j = url.pathname.endsWith('/media') ? { id: 'c1' }
      : url.pathname.endsWith('/media_publish') ? { id: 'm1' }
      : { status_code: vueltas++ ? 'FINISHED' : 'IN_PROGRESS' };
    return { ok: true, status: 200, json: async () => j };
  };
  const api = cliente({ token: 'EAAx', userId: '99', fetch });
  assert.equal(await publicarUno(api, posts[0], { imagen: 'https://x/y.jpg', pausa: async () => {} }), 'm1');
  assert.deepEqual(llamadas, ['POST https://graph.facebook.com/99/media', 'GET https://graph.facebook.com/c1', 'GET https://graph.facebook.com/c1', 'POST https://graph.facebook.com/99/media_publish']);
});
test('un error de Instagram corta la corrida y no muestra el token', async () => {
  const fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'token vencido' } }) });
  await assert.rejects(cliente({ token: 'EAAsecreto', userId: '1', fetch })('GET', '{yo}/media'), (e) => /token vencido/.test(e.message) && !/secreto/.test(e.message));
});
