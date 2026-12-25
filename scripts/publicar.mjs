// Publica en Instagram los posts pendientes de posts/*.yaml, en orden de fecha.
// Por defecto es una prueba: muestra qué publicaría. Publica de verdad solo con --publicar.
//   node scripts/publicar.mjs --cantidad=3
//   IG_TOKEN=... IG_USER_ID=... node scripts/publicar.mjs --publicar
import * as yaml from 'js-yaml';
import { readFileSync, readdirSync, writeFileSync, appendFileSync, existsSync } from 'fs';
import { join, basename } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const RAIZ = fileURLToPath(new URL('..', import.meta.url));
const REPO = process.env.GITHUB_REPOSITORY || 'juanpablobarrandeguy/barrandeguydev-ig';
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

export function hoyEnBuenosAires(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(d);
}

export function leerPosts(raiz = RAIZ) {
  return readdirSync(join(raiz, 'posts'))
    .filter((f) => f.endsWith('.yaml'))
    .sort()
    .map((f) => {
      const id = basename(f, '.yaml');
      const d = yaml.load(readFileSync(join(raiz, 'posts', f), 'utf8'));
      return { id, fecha: id.slice(0, 10), caption: (d.caption || '').trim(), alt: d.alt_text || '' };
    });
}

// Sin cantidad, sale todo lo que comparte la fecha más vieja pendiente (el 5/1 son tres; después, uno por semana).
export function elegir(posts, publicados, hoy, cantidad) {
  const hechos = new Set(publicados.map((p) => p.id));
  const pendientes = posts.filter((p) => !hechos.has(p.id));
  const vencidos = pendientes.filter((p) => p.fecha <= hoy);
  const tanda = cantidad ? vencidos.slice(0, cantidad) : vencidos.filter((p) => p.fecha === vencidos[0].fecha).slice(0, 5);
  return { pendientes, tanda };
}

// Los tokens "EAA..." van contra graph.facebook.com; los "IG..." contra graph.instagram.com.
export function cliente({ token, userId, fetch = globalThis.fetch }) {
  const base = token.startsWith('IG') ? 'https://graph.instagram.com' : 'https://graph.facebook.com';
  return async (metodo, ruta, params = {}) => {
    const url = new URL(`${base}/${ruta.replace('{yo}', userId)}`);
    const cuerpo = new URLSearchParams(params);
    if (metodo === 'GET') url.search = cuerpo;
    const r = await fetch(url, {
      method: metodo,
      headers: { Authorization: `Bearer ${token}` },
      ...(metodo === 'POST' ? { body: cuerpo } : {}),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(`Instagram respondió ${r.status}: ${j.error?.message || 'sin detalle'}`);
    return j;
  };
}

export async function publicarUno(api, post, { imagen, pausa = espera }) {
  const { id: contenedor } = await api('POST', '{yo}/media', { image_url: imagen, caption: post.caption, alt_text: post.alt });
  for (let i = 0; ; i++) {
    const { status_code } = await api('GET', contenedor, { fields: 'status_code' });
    if (status_code === 'FINISHED') break;
    if (status_code === 'ERROR' || status_code === 'EXPIRED') throw new Error(`La imagen de ${post.id} quedó en estado ${status_code}`);
    if (i >= 20) throw new Error(`La imagen de ${post.id} no terminó de procesarse`);
    await pausa(3000);
  }
  const { id } = await api('POST', '{yo}/media_publish', { creation_id: contenedor });
  return id;
}

// Comprueba la cuenta y el permiso de publicar, sin publicar nada.
export async function comprobar(api) {
  const { username } = await api('GET', '{yo}', { fields: 'username' });
  await api('GET', '{yo}/content_publishing_limit');
  return username;
}

async function main() {
  const args = process.argv.slice(2);
  const deVerdad = args.includes('--publicar');
  const cantidad = process.env.GITHUB_EVENT_NAME === 'schedule' ? 0 : Math.min(5, Math.max(1, Number(args.find((a) => a.startsWith('--cantidad='))?.split('=')[1]) || 1));
  const archivo = join(RAIZ, 'state/published.json');
  const publicados = JSON.parse(readFileSync(archivo, 'utf8'));
  const hoy = hoyEnBuenosAires();
  const { pendientes, tanda } = elegir(leerPosts(), publicados, hoy, cantidad);

  if (!tanda.length) console.log(`Hoy (${hoy}) no hay nada para publicar. Próximo: ${pendientes[0]?.id || 'ninguno, falta un lote nuevo'}`);
  for (const p of tanda) {
    if (!existsSync(join(RAIZ, 'public', `${p.id}.jpg`))) throw new Error(`Falta la imagen public/${p.id}.jpg. Corré el workflow render.`);
    if (!p.caption || p.caption.length > 2200) throw new Error(`El texto de ${p.id} está vacío o pasa los 2200 caracteres`);
  }

  if (!deVerdad) {
    for (const p of tanda) console.log(`\n[PRUEBA] ${p.id}\n${p.caption}`);
    const { IG_TOKEN: token, IG_USER_ID: userId } = process.env;
    if (token && userId) console.log(`\nToken en orden: puede publicar en @${await comprobar(cliente({ token, userId }))}`);
    else console.log('\nTodavía no están cargados IG_TOKEN e IG_USER_ID.');
  } else if (tanda.length) {
    const { IG_TOKEN: token, IG_USER_ID: userId } = process.env;
    if (!token || !userId) throw new Error('Faltan IG_TOKEN o IG_USER_ID en los secrets del repo');
    const api = cliente({ token, userId });
    // Si una corrida anterior publicó pero no llegó a guardar el estado, acá se detecta y no se repite.
    const { data = [] } = await api('GET', '{yo}/media', { fields: 'id,caption', limit: '50' });
    for (const p of tanda) {
      const ya = data.find((m) => (m.caption || '').trim() === p.caption);
      const mediaId = ya?.id || await publicarUno(api, p, { imagen: `https://raw.githubusercontent.com/${REPO}/main/public/${p.id}.jpg` });
      publicados.push({ id: p.id, media_id: mediaId, publicado: new Date().toISOString() });
      writeFileSync(archivo, JSON.stringify(publicados, null, 2) + '\n');
      console.log(`${ya ? 'Ya estaba publicado' : 'Publicado'}: ${p.id}`);
    }
  }
  const quedan = pendientes.length - (deVerdad ? tanda.length : 0);
  console.log(`\nQuedan ${quedan} posts en la cola.`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `quedan=${quedan}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
