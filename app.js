const APP_VERSION = 'v10';   // debe coincidir con el número de cafeteria-dep-vN en sw.js
/* app.js — App de los dependientes: entrar, vender, ver stock y entradas, resumen del turno.
   No tiene costos, ni lotes, ni nada del administrador: solo catálogo, precios y envíos. */

const MENU = [['vender', 'Vender'], ['stock', 'Stock'], ['entradas', 'Entradas'], ['turno', 'Cuadre'], ['mas', 'Más']];
const MAX_FALLOS = 5;
const ITER_MIN = 1000;

const $ = (sel, raiz = document) => raiz.querySelector(sel);
const $$ = (sel, raiz = document) => [...raiz.querySelectorAll(sel)];
const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = t => String(t == null ? '' : t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
const din = c => (c / 100).toFixed(2);
const fmtNum = c => (c == null ? '' : c % 100 === 0 ? String(c / 100) : din(c));
const fmtPrecio = c => (c == null ? '' : '$' + fmtNum(c));   // todo el dinero se muestra con $ para no confundirlo con cantidades
const aCentavos = t => /^\d+([.,]\d{1,2})?$/.test(String(t).trim()) ? Math.round(parseFloat(String(t).trim().replace(',', '.')) * 100) : null;
const fechaHora = t => new Date(t).toLocaleString('es');
const hora = t => new Date(t).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });

const estado = {
  establecimiento: 'Cafetería', version: 0, catalogoFecha: 0,
  productos: [], dependientes: [], envios: [], ventas: [], cierres: [], voz: { texto: '', lineas: [] }, conteos: {}, verVentas: false, modo: 'anotar', apodos: {}, guardado: null, desdeVoz: false,
  sesion: null,           // { dependienteId, nombre, turnoId }
  turno: null,
  carrito: [],
  pestana: 'vender', busqueda: '', categoria: 'Todas', limite: 60
};

function nombreTipo(tipo, plural) {
  const t = String(tipo || '').toLowerCase();
  if (!plural) return t;
  if (/[aeiouáéíóú]$/.test(t)) return t + 's';
  if (t.endsWith('z')) return t.slice(0, -1) + 'ces';
  return t + 'es';
}

let _temporizador;
function aviso(texto, error = false) {
  const a = $('#aviso');
  a.textContent = texto;
  a.className = 'visible' + (error ? ' error' : '');
  clearTimeout(_temporizador);
  _temporizador = setTimeout(() => { a.className = ''; }, error ? 4500 : 2200);
}

function abrirPanel(html) {
  const p = $('#panel');
  p.innerHTML = `<div class="hoja">${html}</div>`;
  p.classList.add('abierto');
  p.scrollTop = 0;
  document.body.style.overflow = 'hidden';
}
function cerrarPanel() {
  const p = $('#panel');
  p.classList.remove('abierto');
  p.innerHTML = '';
  document.body.style.overflow = '';
}

/* ---------- selector propio (sin listas desplegables del navegador) ---------- */

const _sel = {};
function selector(id, cfg) {
  _sel[id] = cfg;
  const v = cfg.valor || '';
  const txt = cfg.etiquetas && v ? (cfg.etiquetas[v] || v) : v;
  return `<button type="button" class="sel${v ? '' : ' vacio-sel'}" id="${id}" data-valor="${esc(v)}"><span class="sel-txt">${esc(txt || cfg.vacio || 'Elegir…')}</span><span class="sel-flecha">▾</span></button>`;
}
const valorSel = id => ($('#' + id) || { dataset: {} }).dataset.valor || '';
function ponerSel(id, valor) {
  const b = $('#' + id);
  if (!b) return;
  const cfg = _sel[id] || {};
  b.dataset.valor = valor || '';
  b.classList.toggle('vacio-sel', !valor);
  $('.sel-txt', b).textContent = valor ? ((cfg.etiquetas && cfg.etiquetas[valor]) || valor) : (cfg.vacio || 'Elegir…');
}
function cerrarSelector() { const s = $('#selector'); s.hidden = true; s.innerHTML = ''; }
function enlazarSelectores(raiz = document) { $$('.sel', raiz).forEach(b => { b.onclick = () => abrirSelector(b.id); }); }
function abrirSelector(id) {
  const cfg = _sel[id];
  const boton = $('#' + id);
  if (!cfg || !boton) return;
  const actual = boton.dataset.valor;
  const opciones = typeof cfg.opciones === 'function' ? cfg.opciones() : cfg.opciones;
  const s = $('#selector');
  s.innerHTML = `<div class="sel-hoja" role="dialog"><h3>${esc(cfg.titulo || 'Elegir')}</h3>
    ${cfg.buscar ? '<input id="sel-q" type="search" placeholder="Buscar…" autocomplete="off">' : ''}
    <div class="sel-lista" id="sel-lista"></div>
    <button type="button" class="sec grande" id="sel-cerrar">Cancelar</button></div>`;
  s.hidden = false;
  const elegir = v => { cerrarSelector(); ponerSel(id, v); boton.dispatchEvent(new Event('change', { bubbles: true })); };
  const pintar = () => {
    const q = $('#sel-q') ? norm($('#sel-q').value) : '';
    const filas = opciones.filter(o => norm((cfg.etiquetas && cfg.etiquetas[o]) || o).includes(q));
    $('#sel-lista').innerHTML = filas.map(o => `<button type="button"${o === actual ? ' class="on"' : ''} data-v="${esc(o)}">${esc((cfg.etiquetas && cfg.etiquetas[o]) || o)}</button>`).join('') || '<p class="vacio">Nada con ese texto.</p>';
    $$('#sel-lista button').forEach(b => { b.onclick = () => elegir(b.dataset.v); });
  };
  pintar();
  if ($('#sel-q')) $('#sel-q').oninput = pintar;
  $('#sel-cerrar').onclick = cerrarSelector;
  s.onclick = ev => { if (ev.target === s) cerrarSelector(); };
}

/* ---------- códigos de los dependientes ---------- */

const aB64 = u8 => btoa(String.fromCharCode(...u8));
const deB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function huella(codigo, salt, iter) {
  const llave = await crypto.subtle.importKey('raw', new TextEncoder().encode(codigo), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: deB64(salt), iterations: iter }, llave, 256);
  return aB64(new Uint8Array(bits));
}
function iguales(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function codigoCorrecto(dep, codigo) {
  if (!/^\d{6}$/.test(codigo) || dep.iter < ITER_MIN) return false;
  return iguales(await huella(codigo, dep.salt, dep.iter), dep.hash);
}

/* ---------- datos y stock ---------- */

async function recargar() {
  const [productos, dependientes, envios, ventas, cierres, establecimiento, version, catalogoFecha, turno] = await Promise.all([
    DB.listar('productos'), DB.listar('dependientes'), DB.listar('envios'), DB.listar('ventas'), DB.listar('cierres'),
    DB.leerConfig('establecimiento', 'Cafetería'), DB.leerConfig('versionCatalogo', 0), DB.leerConfig('catalogoFecha', 0),
    DB.turnoAbierto()
  ]);
  const cont = await DB.leerConfig('conteos', null);
  estado.conteos = cont && turno && cont.turnoId === turno.id ? cont.items : {};
  Object.assign(estado, { productos, dependientes, envios, ventas, cierres, establecimiento, version, catalogoFecha, turno });
  pintar();
}

/* unidades en cafetería por producto = enviado − vendido */
function mapaStock() {
  const m = {};
  for (const e of estado.envios) m[e.productoId] = (m[e.productoId] || 0) + e.unidades;
  for (const v of estado.ventas) for (const l of v.lineas) m[l.productoId] = (m[l.productoId] || 0) - l.unidades;
  // lo que los dependientes anotaron en un cierre como diferencia real (faltantes o sobrantes) también cuenta
  for (const c of estado.cierres) for (const d of c.diferencias || []) m[d.productoId] = (m[d.productoId] || 0) + d.delta;
  return m;
}

/* “2 cajas, 3 cajetillas y 7 cigarrillos”: reparte las unidades en los formatos del producto, de mayor a menor */
function textoStock(p, unidades) {
  if (unidades <= 0) return unidades === 0 ? 'sin stock' : `${unidades} u (faltan)`;
  let resto = unidades;
  const partes = [];
  const fs = [...p.formatos].sort((a, b) => b.unidades - a.unidades);
  for (const f of fs) {
    const n = Math.floor(resto / f.unidades);
    if (n > 0) { partes.push(`${n} ${nombreTipo(f.nombre, n !== 1)}`); resto -= n * f.unidades; }
  }
  if (resto > 0) partes.push(`${resto} u`);
  return partes.length > 1 ? partes.slice(0, -1).join(', ') + ' y ' + partes[partes.length - 1] : partes[0];
}

/* Cantidad en formatos para la tabla: “21 cajetillas y 19 cigarrillos”; 0 → “0”; negativo → “−3 u (sin existencia)” */
function cantTexto(p, u) {
  if (u === 0) return '0';
  if (u < 0) return `−${-u} u`;
  return textoStock(p, u);
}

/* El cuadre de un turno: por producto, lo que había al empezar, lo que entró, lo que salió (vendido) y lo que debe quedar.
   Inicio = lo del turno anterior: envíos que ya estaban + ajustes de cierres anteriores − ventas anteriores. Todo en unidades. */
function calcularCuadre(t) {
  const fin = t.fin || Infinity;
  const f = { ini: {}, ent: {}, sal: {}, saldo: {} };
  const suma = (o, k, n) => { o[k] = (o[k] || 0) + n; };
  for (const e of estado.envios) {
    const imp = e.importado || 0;
    if (imp < t.inicio) suma(f.ini, e.productoId, e.unidades);
    else if (imp <= fin) suma(f.ent, e.productoId, e.unidades);
  }
  for (const c of estado.cierres) if (c.fin <= t.inicio) for (const d of c.diferencias || []) suma(f.ini, d.productoId, d.delta);
  for (const v of estado.ventas) {
    if (v.turnoId === t.id) for (const l of v.lineas) { suma(f.sal, l.productoId, l.unidades); suma(f.saldo, l.productoId, l.subtotal); }
    else if (v.fecha < t.inicio) for (const l of v.lineas) suma(f.ini, l.productoId, -l.unidades);
  }
  const filas = estado.productos.map(p => {
    const ini = f.ini[p.id] || 0, ent = f.ent[p.id] || 0, sal = f.sal[p.id] || 0;
    return { p, ini, ent, sal, cie: ini + ent - sal, saldo: f.saldo[p.id] || 0 };
  });
  const vendidos = filas.filter(r => r.sal > 0).sort((x, y) => y.saldo - x.saldo || y.sal - x.sal || x.p.nombre.localeCompare(y.p.nombre, 'es'));
  const sinVenta = filas.filter(r => r.sal === 0).sort((x, y) => x.p.nombre.localeCompare(y.p.nombre, 'es'));
  return { vendidos, sinVenta, todas: filas };
}

const vendibles = p => p.formatos.filter(f => f.precio != null).sort((a, b) => b.unidades - a.unidades);

/* ---------- pantallas ---------- */

function pintarMenu() {
  const porEnviar = estado.cierres.filter(c => !c.enviado && c.estado !== 'pendiente').length;
  $('#menu').innerHTML = MENU.map(([id, t]) => `<button data-p="${id}" class="${estado.pestana === id ? 'activa' : ''}">${t}${id === 'mas' && porEnviar ? ' <span class="punto">●</span>' : ''}</button>`).join('');
  $$('#menu button').forEach(b => { b.onclick = () => { estado.pestana = b.dataset.p; cerrarPanel(); pintar(); window.scrollTo(0, 0); }; });
}

function pintarTitulo() {
  $('#titulo').textContent = '☕ ' + estado.establecimiento + (estado.sesion ? ' · ' + estado.sesion.nombre : '');
  document.title = estado.establecimiento;
  $('#btn-salir').hidden = !estado.sesion;
}

function pintarBarraCarrito() {
  const n = estado.carrito.reduce((s, l) => s + l.cantidad, 0);
  const b = $('#barra-carrito');
  b.hidden = !(estado.sesion && n && estado.pestana === 'vender' && estado.modo !== 'voz');
  if (!b.hidden) $('#btn-carrito').innerHTML = `<span>🛒 ${n} ${n === 1 ? 'artículo' : 'artículos'}</span><b>COBRAR ${fmtPrecio(totalCarrito())}</b>`;
}

const totalCarrito = () => estado.carrito.reduce((s, l) => s + l.cantidad * l.precio, 0);

function pintar() {
  pintarTitulo();
  if (!estado.sesion) { $('#menu').innerHTML = ''; $('#barra-carrito').hidden = true; return; }
  pintarMenu();
  const v = { vender: estado.modo === 'voz' ? vistaVoz : vistaVender, voz: vistaVoz, stock: vistaStock, entradas: vistaEntradas, turno: vistaTurno, mas: vistaMas }[estado.pestana];
  v();
  pintarBarraCarrito();
}

/* ----- vender ----- */

const cantEnCarrito = (id, fmt) => (estado.carrito.find(x => x.productoId === id && x.formato === fmt) || {}).cantidad || 0;

function agregarAlCarrito(p, f, d = 1) {
  const l = estado.carrito.find(x => x.productoId === p.id && x.formato === f.nombre);
  if (l) { l.cantidad += d; if (l.cantidad < 1) estado.carrito.splice(estado.carrito.indexOf(l), 1); }
  else if (d > 0) estado.carrito.push({ productoId: p.id, nombre: p.nombre, formato: f.nombre, unidadesPor: f.unidades, precio: f.precio, cantidad: 1 });
  pintarBarraCarrito();
}

function vistaVender() {
  const st = mapaStock();
  // lo que más se vende sale primero; lo agotado, al final
  const vendido = {};
  for (const v of estado.ventas) for (const l of v.lineas) vendido[l.productoId] = (vendido[l.productoId] || 0) + l.unidades;
  const cats = ['Todas', ...new Set(estado.productos.filter(p => vendibles(p).length).map(p => p.categoria))];
  $('#vista').innerHTML = `
    <div class="modo-venta"><button class="sec on" type="button">✍️ Anotar</button><button class="sec" type="button" id="v-voz">🎤 Dictar</button></div>
    <div class="buscador"><input id="v-q" type="search" placeholder="🔍 Buscar producto…" autocomplete="off" value="${esc(estado.busqueda)}"></div>
    <div class="chips">${cats.map(c => `<button class="chip${c === estado.categoria ? ' activo' : ''}" data-c="${esc(c)}">${esc(c)}</button>`).join('')}</div>
    <div id="v-lista"></div>
    <div style="height:90px"></div>`;
  const lista = () => {
    const q = norm(estado.busqueda);
    const ps = estado.productos
      .filter(p => vendibles(p).length && (estado.categoria === 'Todas' || p.categoria === estado.categoria) && (!q || norm(p.nombre).includes(q)))
      .sort((a, b) => ((st[b.id] || 0) > 0) - ((st[a.id] || 0) > 0)
        || (q ? norm(b.nombre).startsWith(q) - norm(a.nombre).startsWith(q) : 0)
        || (vendido[b.id] || 0) - (vendido[a.id] || 0)
        || a.nombre.localeCompare(b.nombre, 'es'));
    const ver = ps.slice(0, estado.limite);
    $('#v-lista').innerHTML = ver.map(p => {
      const u = st[p.id] || 0;
      return `<div class="fila-prod${u <= 0 ? ' sin' : ''}">
        <div class="cab-prod"><b>${esc(p.nombre)}</b>${u <= 0 ? '<span class="agotado">Agotado</span>' : ''}</div>
        <div class="botones-precio">${vendibles(p).map(f => {
          const n = cantEnCarrito(p.id, f.nombre);
          const falta = f.unidades * (n + 1) > u;
          return `<div class="opc">${n ? `<button class="menos" aria-label="Quitar uno" data-p="${esc(p.id)}" data-f="${esc(f.nombre)}" data-d="-1">−</button>` : ''}
            <button class="fmt${n ? ' en' : ''}${falta ? ' falta' : ''}" data-p="${esc(p.id)}" data-f="${esc(f.nombre)}" data-d="1">
              <span class="fn">${esc(f.nombre)}</span><span class="pr">${fmtPrecio(f.precio)}</span>${n ? `<i class="cnt">${n}</i>` : ''}
            </button></div>`;
        }).join('')}</div>
      </div>`;
    }).join('') || '<p class="vacio">Ningún producto con ese nombre.</p>';
    if (ps.length > ver.length) $('#v-lista').insertAdjacentHTML('beforeend', `<button class="sec grande" id="v-mas">Mostrar más (${ps.length - ver.length})</button>`);
    $$('#v-lista .opc button').forEach(b => {
      b.onclick = () => {
        const p = estado.productos.find(x => x.id === b.dataset.p);
        agregarAlCarrito(p, p.formatos.find(f => f.nombre === b.dataset.f), Number(b.dataset.d));
        lista();
      };
    });
    const mas = $('#v-mas');
    if (mas) mas.onclick = () => { estado.limite += 60; lista(); };
  };
  $('#v-voz').onclick = () => { cambiarModo('voz'); };
  $('#v-q').oninput = e => { estado.busqueda = e.target.value; estado.limite = 60; lista(); };
  $$('.chip').forEach(b => { b.onclick = () => { estado.categoria = b.dataset.c; estado.limite = 60; vistaVender(); }; });
  lista();
}

/* ----- vender dictando: la app propone, el dependiente revisa ----- */

function formatoMasUsado() {
  const c = {};
  for (const v of estado.ventas) for (const l of v.lineas) { c[l.productoId] = c[l.productoId] || {}; c[l.productoId][l.formato] = (c[l.productoId][l.formato] || 0) + l.cantidad; }
  const r = {};
  for (const id in c) r[id] = Object.keys(c[id]).sort((x, y) => c[id][y] - c[id][x])[0];
  return r;
}

function elegirProductoVoz(alElegir) {
  const s = $('#selector');
  const ps = estado.productos.filter(vendibles_ok).sort((x, y) => x.nombre.localeCompare(y.nombre, 'es'));
  s.innerHTML = `<div class="sel-hoja" role="dialog"><h3>Elegir producto</h3>
    <input id="sel-q" type="search" placeholder="Buscar…" autocomplete="off">
    <div class="sel-lista" id="sel-lista"></div>
    <button type="button" class="sec grande" id="sel-cerrar">Cancelar</button></div>`;
  s.hidden = false;
  const pintarLista = () => {
    const q = norm($('#sel-q').value);
    const fs = ps.filter(p => !q || norm(p.nombre).includes(q)).slice(0, 80);
    $('#sel-lista').innerHTML = fs.map(p => `<button type="button" data-v="${esc(p.id)}">${esc(p.nombre)}</button>`).join('') || '<p class="vacio">Nada con ese texto.</p>';
    $$('#sel-lista button').forEach(b => { b.onclick = () => { cerrarSelector(); alElegir(estado.productos.find(x => x.id === b.dataset.v)); }; });
  };
  pintarLista();
  $('#sel-q').oninput = pintarLista;
  $('#sel-cerrar').onclick = cerrarSelector;
  s.onclick = ev => { if (ev.target === s) cerrarSelector(); };
}
const vendibles_ok = p => vendibles(p).length > 0;

async function aprender(l, p) {
  // si el dependiente corrige un producto, la próxima vez que se oiga lo mismo ya sabe cuál es
  const clave = Voz.clave(l.texto, p);
  if (!clave || (l.productoId === p.id && l.estado === 'ok')) return;
  estado.apodos[clave] = p.id;
  await DB.guardarConfig('apodos', estado.apodos);
  aviso(`Aprendido: “${clave}” = ${p.nombre}`);
}
let _rec = null;
async function cambiarModo(m) {
  estado.modo = m;
  estado.pestana = 'vender';
  if (estado.sesion) await DB.guardarConfig('modo_' + estado.sesion.dependienteId, m);   // cada dependiente conserva su forma de vender
  pintar(); window.scrollTo(0, 0);
}
function finCobroVoz(vendida) {
  if (!estado.desdeVoz) return;
  estado.desdeVoz = false;
  estado.carrito = estado.guardado || [];      // el carrito de "Anotar" queda como estaba
  estado.guardado = null;
  if (vendida) estado.voz = { texto: '', lineas: [] };   // pantalla limpia para el próximo pedido
}

function vistaVoz() {
  const v = estado.voz;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  $('#vista').innerHTML = `
    <div class="modo-venta"><button class="sec" type="button" id="vz-atras">✍️ Anotar</button><button class="sec on" type="button">🎤 Dictar</button></div>
    <button class="primario grande" id="vz-mic" type="button">🎤 Tocar y hablar</button>
    <label class="campo"><span>Lo que se entendió (puedes corregirlo, escribirlo o dictarlo con el teclado) <small>· dictado v5</small></span>
      <textarea id="vz-txt" rows="3" placeholder="Ej: tres Hollywood, una pizza y dos refrescos">${esc(v.texto)}</textarea></label>
    <div class="doble"><button class="sec grande" id="vz-ent" type="button">Entender pedido</button><button class="sec grande peligro" id="vz-borrar" type="button">🗑 Borrar todo</button></div>
    <div id="vz-res"></div>
    <div style="height:90px"></div>`;
  const txt = $('#vz-txt');
  const mic = $('#vz-mic');
  let oyendo = false;
  const entender = () => {
    v.texto = txt.value;
    v.lineas = Voz.interpretar(v.texto, estado.productos, formatoMasUsado(), mapaStock(), estado.apodos);
    pintaRes();
  };
  const pintaRes = () => {
    const prod = id => estado.productos.find(p => p.id === id);
    const fmt = (p, n) => p.formatos.find(f => f.nombre === n);
    const total = v.lineas.reduce((s, l) => { const p = l.productoId && prod(l.productoId); const f = p && fmt(p, l.formato); return s + (f ? f.precio * l.cantidad : 0); }, 0);
    const pend = v.lineas.filter(l => l.estado !== 'ok').length;
    $('#vz-res').innerHTML = (v.lineas.length ? `<h2>Revisa el pedido</h2>` : '') + v.lineas.map((l, i) => {
      const p = l.productoId && prod(l.productoId);
      if (!p) return `<div class="vz-linea no"><div class="vz-t"><b>No encontré:</b> “${esc(l.texto)}”</div>
        <div class="vz-acc"><button type="button" class="sec" data-a="prod" data-i="${i}">Elegir producto</button><button type="button" class="sec" data-a="del" data-i="${i}">Quitar</button></div></div>`;
      const f = fmt(p, l.formato);
      const hay = mapaStock()[p.id] || 0, pide = l.cantidad * f.unidades;
      const nota = pide > hay ? (hay <= 0 ? 'Según el sistema está agotado.' : 'Según el sistema solo quedan ' + textoStock(p, hay) + '.') : l.estado === 'supuesto' ? 'Supuse este formato: ¿es el correcto?' : l.estado === 'dudoso' ? '¿Es este producto?' : '';
      return `<div class="vz-linea ${l.estado === 'ok' ? '' : 'rev'}">
        <div class="vz-t"><button type="button" class="vz-nombre" data-a="prod" data-i="${i}">${esc(p.nombre)} ✎</button>
          <span class="vz-sub">${fmtPrecio(f.precio * l.cantidad)}</span></div>
        ${nota ? `<div class="vz-nota">${nota}</div>` : ''}
        <div class="vz-formatos">${vendibles(p).map(x => `<button type="button" class="chip${x.nombre === l.formato ? ' activo' : ''}" data-a="fmt" data-i="${i}" data-f="${esc(x.nombre)}">${esc(x.nombre)} ${fmtPrecio(x.precio)}</button>`).join('')}</div>
        <div class="vz-acc"><div class="cant"><button class="sec" type="button" data-a="q" data-d="-1" data-i="${i}">−</button><b>${l.cantidad}</b><button class="sec" type="button" data-a="q" data-d="1" data-i="${i}">+</button></div>
          ${l.estado !== 'ok' ? `<button type="button" class="primario" data-a="ok" data-i="${i}">✔ Está bien</button>` : ''}
          <button type="button" class="sec" data-a="del" data-i="${i}">Quitar</button></div></div>`;
    }).join('') + (v.lineas.length ? `<button class="sec grande" type="button" id="vz-mas">＋ Añadir otro producto</button>
      <div class="total-grande">Total ${fmtPrecio(total)}</div>
      <button class="primario grande" id="vz-cobrar" type="button"${pend ? ' disabled' : ''}>${pend ? `Falta revisar ${pend}` : 'Pasar al cobro'}</button>` : '');
    $$('#vz-res [data-a]').forEach(b => {
      b.onclick = () => {
        const i = Number(b.dataset.i), l = v.lineas[i], a = b.dataset.a;
        if (a === 'del') v.lineas.splice(i, 1);
        else if (a === 'q') { l.cantidad = Math.max(1, l.cantidad + Number(b.dataset.d)); }
        else if (a === 'fmt') { l.formato = b.dataset.f; l.estado = 'ok'; }
        else if (a === 'ok') l.estado = 'ok';
        else if (a === 'prod') { elegirProductoVoz(p => { aprender(l, p); const vs = vendibles(p); l.productoId = p.id; if (!l.formato || !vs.find(f => f.nombre === l.formato)) l.formato = (formatoMasUsado()[p.id] && vs.find(f => f.nombre === formatoMasUsado()[p.id]) ? formatoMasUsado()[p.id] : vs[vs.length - 1].nombre); l.estado = 'ok'; pintaRes(); }); return; }
        pintaRes();
      };
    });
    if ($('#vz-mas')) $('#vz-mas').onclick = () => elegirProductoVoz(p => { const vs = vendibles(p); v.lineas.push({ productoId: p.id, formato: vs[vs.length - 1].nombre, cantidad: 1, estado: 'supuesto', texto: p.nombre }); pintaRes(); });
    if ($('#vz-cobrar')) $('#vz-cobrar').onclick = () => {
      if (v.lineas.some(l => l.estado !== 'ok')) return aviso('Revisa las líneas marcadas.', true);
      estado.guardado = estado.carrito;
      estado.carrito = v.lineas.map(l => { const p = prod(l.productoId), f = fmt(p, l.formato); return { productoId: p.id, nombre: p.nombre, formato: f.nombre, unidadesPor: f.unidades, precio: f.precio, cantidad: l.cantidad }; });
      estado.desdeVoz = true;
      abrirCarrito();
    };
  };
  $('#vz-atras').onclick = () => { if (_rec && oyendo) try { _rec.abort(); } catch (e) {} cambiarModo('anotar'); };
  $('#vz-borrar').onclick = () => {
    if (_rec && oyendo) { try { _rec.abort(); } catch (e) {} }
    oyendo = false; siguen = false; acum = '';
    estado.voz = { texto: '', lineas: [] };
    vistaVoz();
  };
  $('#vz-ent').onclick = () => { if (!txt.value.trim()) return aviso('Di o escribe el pedido primero.', true); entender(); };
    let acum = txt.value.trim();
    let siguen = true, ultimo = '';
    const nueva = () => {
      ultimo = '';
      _rec = new SR();
      _rec.lang = 'es-419'; _rec.continuous = false; _rec.interimResults = false;   // una frase por vuelta: así Android no repite lo ya dicho
      _rec.onresult = e => {
        // Android a veces entrega la misma frase varias veces: se toma SOLO el último resultado y se reemplaza, nunca se suma
        const r = e.results[e.results.length - 1];
        if (r && r[0]) { ultimo = r[0].transcript; txt.value = Voz.limpiar((acum + ' ' + ultimo).trim()); v.texto = txt.value; }
      };
      _rec.onerror = e => {
        if (e.error === 'no-speech') return;   // silencio: sigue escuchando
        siguen = false;
        aviso(e.error === 'network' ? 'Sin internet: el dictado no funciona. Usa el micrófono del teclado o escribe.' : e.error === 'not-allowed' ? 'Permite el micrófono en el navegador.' : 'No se pudo escuchar (' + e.error + ').', true);
      };
      _rec.onend = () => {
        acum = Voz.limpiar((acum + ' ' + ultimo).trim()); ultimo = '';
        txt.value = acum; v.texto = acum;
        if (siguen && $('#vz-mic') && oyendo) { try { nueva(); _rec.start(); return; } catch (e) { /* cae al cierre */ } }
        oyendo = false;
        if (!$('#vz-mic')) return;
        mic.textContent = '🎤 Tocar y hablar'; mic.classList.remove('grabando');
        if (txt.value.trim()) entender();
      };
    };
    mic.onclick = () => {
      if (oyendo) { siguen = false; oyendo = false; try { _rec.stop(); } catch (e) {} return; }
      if (!SR) return aviso('Este navegador no tiene dictado. Usa el micrófono del teclado en la casilla.', true);
      acum = txt.value.trim(); siguen = true;
      nueva();
      try { _rec.start(); oyendo = true; mic.textContent = '⏹ Tocar para terminar'; mic.classList.add('grabando'); } catch (e) { aviso('No se pudo iniciar el micrófono.', true); }
    };
  txt.oninput = () => { v.texto = txt.value; };
  if (v.lineas.length) pintaRes();
}

function abrirCarrito() {
  if (!estado.carrito.length) { cerrarPanel(); finCobroVoz(false); return pintar(); }
  const total = totalCarrito();
  let metodo = '';
  abrirPanel(`
    <h2>Carrito</h2>
    <div id="c-lineas">${estado.carrito.map((l, i) => `
      <div class="linea-carrito">
        <div><b>${esc(l.nombre)}</b><br><small>${esc(l.formato)} · ${fmtPrecio(l.precio)} c/u · <b>${fmtPrecio(l.cantidad * l.precio)}</b></small></div>
        <div class="cant"><button class="sec" data-i="${i}" data-d="-1">−</button><b>${l.cantidad}</b><button class="sec" data-i="${i}" data-d="1">+</button></div>
      </div>`).join('')}</div>
    <div class="total-grande">Total ${fmtPrecio(total)}</div>
    <div class="metodos">
      <button id="c-efe" type="button">💵 Efectivo</button>
      <button id="c-tra" type="button">📲 Transferencia</button>
    </div>
    <div id="c-vuelto"></div>
    <button class="primario grande" id="c-ok">Registrar venta · ${fmtPrecio(total)}</button>
    <button class="sec grande" id="c-cerrar" style="margin-top:10px">Seguir vendiendo</button>`);
  $('#c-cerrar').onclick = () => { cerrarPanel(); const v = estado.desdeVoz; finCobroVoz(false); if (v) pintar(); else pintarBarraCarrito(); };
  $$('.linea-carrito button').forEach(b => {
    b.onclick = () => {
      const l = estado.carrito[Number(b.dataset.i)];
      l.cantidad += Number(b.dataset.d);
      if (l.cantidad < 1) estado.carrito.splice(Number(b.dataset.i), 1);
      abrirCarrito(); pintarBarraCarrito();
    };
  });
  const marcar = m => {
    metodo = m;
    $('#c-efe').classList.toggle('on', m === 'efectivo');
    $('#c-tra').classList.toggle('on', m === 'transferencia');
    if (m === 'efectivo') {
      $('#c-vuelto').innerHTML = `<button class="sec" id="c-calc" type="button">Calcular vuelto</button><div id="c-vcaja"></div>`;
      $('#c-calc').onclick = () => {
        $('#c-calc').hidden = true;
        $('#c-vcaja').innerHTML = `<label>El cliente paga con<input id="c-rec" inputmode="decimal" placeholder="Ej: ${Math.ceil(total / 100 / 100) * 100}" autocomplete="off"></label><div class="vuelto" id="c-vuel"></div>`;
        $('#c-rec').oninput = () => {
          const r = aCentavos($('#c-rec').value);
          $('#c-vuel').textContent = r == null ? '' : r < total ? `Faltan ${fmtPrecio(total - r)}` : `Vuelto: ${fmtPrecio(r - total)}`;
        };
        $('#c-rec').focus();
      };
    } else $('#c-vuelto').innerHTML = '';
  };
  $('#c-efe').onclick = () => marcar('efectivo');
  $('#c-tra').onclick = () => marcar('transferencia');
  $('#c-ok').onclick = async () => {
    if (!metodo) return aviso('Toca 💵 Efectivo o 📲 Transferencia.', true);
    // ¿alguna línea deja el stock en negativo?
    const st = mapaStock();
    const pedido = {};
    estado.carrito.forEach(l => { pedido[l.productoId] = (pedido[l.productoId] || 0) + l.cantidad * l.unidadesPor; });
    const faltan = Object.keys(pedido).filter(id => pedido[id] > (st[id] || 0));
    if (faltan.length) {
      const nombres = faltan.map(id => estado.productos.find(p => p.id === id).nombre).join(', ');
      if (!confirm(`Según el sistema no hay suficiente stock de: ${nombres}.\n\n¿Vender igual? Quedará anotado para el administrador.`)) return;
    }
    const lineas = estado.carrito.map(l => ({ ...l, sinStock: faltan.includes(l.productoId) }));
    let recibido = null;
    if (metodo === 'efectivo' && $('#c-rec')) recibido = aCentavos($('#c-rec').value);
    const boton = $('#c-ok');
    boton.disabled = true;
    try {
      const v = await DB.registrarVenta({ turnoId: estado.turno.id, dependienteId: estado.sesion.dependienteId, dependiente: estado.sesion.nombre, lineas, metodo, recibido });
      estado.carrito = [];
      estado.busqueda = '';
      cerrarPanel();
      if (estado.desdeVoz) { estado.carrito = estado.guardado || []; estado.guardado = null; estado.desdeVoz = false; estado.voz = { texto: '', lineas: [] }; }
      aviso(`Venta registrada: ${fmtPrecio(v.total)} (${metodo})${v.vuelto ? ' · vuelto ' + fmtPrecio(v.vuelto) : ''}`);
      await recargar();
    } catch (e) {
      boton.disabled = false;
      aviso(e.message || 'No se pudo registrar la venta.', true);
    }
  };
}

/* ----- stock ----- */

function vistaStock() {
  const st = mapaStock();
  $('#vista').innerHTML = `<h2>Stock en cafetería</h2>
    <input id="s-q" type="search" placeholder="Buscar producto…" autocomplete="off" value="${esc(estado.busqueda)}">
    <div id="s-lista"></div>`;
  const lista = () => {
    const q = norm(estado.busqueda);
    const ps = estado.productos.filter(p => !q || norm(p.nombre).includes(q)).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    $('#s-lista').innerHTML = ps.map(p => {
      const u = st[p.id] || 0;
      return `<div class="tarjeta"><b>${esc(p.nombre)}</b><div class="stock${u <= 0 ? ' cero' : ''}">${esc(textoStock(p, u))} <small>(${u} u)</small></div></div>`;
    }).join('') || '<p class="vacio">Nada que mostrar.</p>';
  };
  $('#s-q').oninput = e => { estado.busqueda = e.target.value; lista(); };
  lista();
}

/* ----- entradas: lo que mandó el administrador, tal como lo envió ----- */

function vistaEntradas() {
  const por = id => estado.productos.find(p => p.id === id);
  const es = [...estado.envios].sort((a, b) => b.fecha - a.fecha);
  $('#vista').innerHTML = `<h2>Entradas a cafetería</h2>
    <p class="nota">Lo que te envió el administrador, tal como lo envió.</p>
    ${es.length ? `<ul class="lista-simple">${es.slice(0, 150).map(e => {
      const p = por(e.productoId);
      return `<li><b>${e.cantidad} ${esc(nombreTipo(e.formato, e.cantidad !== 1))}</b> de ${esc(p ? p.nombre : '(producto retirado)')}<small>${e.unidadesPor > 1 ? `${e.unidadesPor} u cada ${esc(nombreTipo(e.formato))} · ` : ''}${e.unidades} u · ${esc(fechaHora(e.fecha))}</small></li>`;
    }).join('')}</ul>` : '<p class="vacio">Todavía no ha llegado nada.</p>'}`;
}

/* ----- turno ----- */

function resumenVentas(vs) {
  const r = { efectivo: 0, transferencia: 0, total: 0, n: vs.length };
  vs.forEach(v => { r[v.metodo] += v.total; r.total += v.total; });
  return r;
}

function vistaTurno() {
  const t = estado.turno;
  if (!t) { $('#vista').innerHTML = '<h2>Cuadre</h2><p class="vacio">No hay turno abierto.</p>'; return; }
  const vs = estado.ventas.filter(v => v.turnoId === t.id).sort((x, y) => y.fecha - x.fecha);
  const r = resumenVentas(vs);
  const { vendidos, sinVenta } = calcularCuadre(t);
  const fila = x => {
    const real = estado.conteos[x.p.id];
    const marcado = real != null && real !== x.cie;
    const agot = x.sal > 0 && x.cie <= 0;
    return `<tr class="fila-cuadre${agot ? ' agotado-f' : ''}${marcado ? ' marcado' : ''}" data-p="${esc(x.p.id)}">
      <th scope="row">${esc(x.p.nombre)}${agot ? `<i class="etq">${x.cie < 0 ? 'VENDIDO SIN EXISTENCIA' : 'AGOTADO'}</i>` : ''}${marcado ? `<i class="etq naranja">Hay ${esc(cantTexto(x.p, real))} · ${real < x.cie ? 'faltan' : 'sobran'} ${esc(cantTexto(x.p, Math.abs(real - x.cie)))}</i>` : ''}</th>
      <td>${esc(cantTexto(x.p, x.ini))}</td><td>${x.ent ? esc(cantTexto(x.p, x.ent)) : '—'}</td><td>${x.sal ? esc(cantTexto(x.p, x.sal)) : '—'}</td>
      <td class="cierre-c">${esc(cantTexto(x.p, x.cie))}</td><td class="dinero">${x.saldo ? fmtPrecio(x.saldo) : '—'}</td></tr>`;
  };
  $('#vista').innerHTML = `<h2>Cuadre</h2>
    <div class="tarjeta sin-clic">
      <p>Turno de <b>${esc(t.dependiente)}</b> desde las ${esc(hora(t.inicio))}</p>
      <div class="resumen-caja">
        <span>Ventas</span><b>${r.n}</b>
        <span>Efectivo</span><b>${fmtPrecio(r.efectivo)}</b>
        <span>Transferencia</span><b>${fmtPrecio(r.transferencia)}</b>
        <span><b>Total vendido</b></span><b>${fmtPrecio(r.total)}</b>
        <span>Para vueltos (dejado por el turno anterior)</span><b>${fmtPrecio(t.fondo || 0)}</b>
        <span><b>Debería haber en caja</b></span><b>${fmtPrecio((t.fondo || 0) + r.efectivo)}</b>
      </div>
    </div>
    <button class="primario grande" id="t-cerrar" type="button">Cerrar turno / cambio de turno</button>
    <p class="nota">Compara la columna <b>Cierre</b> con lo que hay en el estante. Si algo no coincide, toca ese producto y anota cuánto hay de verdad.</p>
    <div class="tabla-cuadre"><table>
      <thead><tr><th>Producto</th><th>Inicio</th><th>Entrada</th><th>Salidas</th><th>Cierre</th><th>Ventas $</th></tr></thead>
      <tbody>${vendidos.map(fila).join('')}
      <tr class="separador"><td colspan="6">${vendidos.length ? 'Productos que no se vendieron en este turno' : 'Todavía no se ha vendido nada en este turno'}</td></tr>
      ${sinVenta.map(fila).join('')}</tbody></table></div>
    <button class="sec grande" id="t-ventas" type="button" style="margin-top:12px">${estado.verVentas ? 'Ocultar' : 'Ver'} las ventas del turno (${vs.length})</button>
    ${estado.verVentas ? (vs.length ? `<ul class="lista-simple">${vs.slice(0, 100).map(v => `<li><b>${fmtPrecio(v.total)}</b> · ${esc(v.metodo)} · ${esc(hora(v.fecha))}<small>${v.lineas.map(l => `${l.cantidad} ${esc(nombreTipo(l.formato, l.cantidad !== 1))} ${esc(l.nombre)}`).join(', ')}</small></li>`).join('')}</ul>` : '<p class="vacio">Todavía no hay ventas.</p>') : ''}`;
  $('#t-cerrar').onclick = abrirCierre;
  $('#t-ventas').onclick = () => { estado.verVentas = !estado.verVentas; vistaTurno(); };
  $$('.fila-cuadre').forEach(tr => { tr.onclick = () => abrirConteo(tr.dataset.p); });
}

/* El dependiente cuenta el estante y anota cuánto hay de verdad de un producto (uno por formato: rueda, cajetilla, cigarrillo…) */
function abrirConteo(id) {
  const t = estado.turno;
  const x = calcularCuadre(t).todas.find(r => r.p.id === id);
  if (!x) return;
  const fs = [...x.p.formatos].sort((m, n) => n.unidades - m.unidades);
  const real = estado.conteos[id];
  const reparto = real == null ? {} : (() => { let rest = real; const o = {}; for (const f of fs) { o[f.nombre] = Math.floor(rest / f.unidades); rest -= o[f.nombre] * f.unidades; } return o; })();
  abrirPanel(`<h2>${esc(x.p.nombre)}</h2>
    <p>El sistema dice que debe quedar: <b>${esc(cantTexto(x.p, x.cie))}</b>.</p>
    <p>Cuenta el estante y escribe cuánto hay de verdad:</p>
    ${fs.map((f, k) => `<label>${esc(nombreTipo(f.nombre, true))}<input class="k-fmt" data-u="${f.unidades}" inputmode="numeric" autocomplete="off" placeholder="0" value="${reparto[f.nombre] ? reparto[f.nombre] : ''}"></label>`).join('')}
    <p class="nota" id="k-res"></p>
    <button class="primario grande" id="k-guardar" type="button">Guardar</button>
    ${real != null ? '<button class="sec grande" id="k-quitar" type="button" style="margin-top:10px">Quitar la diferencia</button>' : ''}
    <button class="sec grande" id="k-no" type="button" style="margin-top:10px">Cancelar</button>`);
  const total = () => $$('.k-fmt').reduce((s, el) => s + (parseInt(el.value, 10) || 0) * Number(el.dataset.u), 0);
  const res = () => { const n = total(); $('#k-res').textContent = `Hay de verdad: ${cantTexto(x.p, n)}` + (n === x.cie ? ' · coincide' : n < x.cie ? ` · faltan ${cantTexto(x.p, x.cie - n)}` : ` · sobran ${cantTexto(x.p, n - x.cie)}`); };
  $$('.k-fmt').forEach(el => { el.oninput = () => { el.value = el.value.replace(/\D/g, '').slice(0, 5); res(); }; });
  res();
  $('#k-no').onclick = cerrarPanel;
  if ($('#k-quitar')) $('#k-quitar').onclick = async () => { delete estado.conteos[id]; await guardarConteos(); cerrarPanel(); vistaTurno(); };
  $('#k-guardar').onclick = async () => {
    const n = total();
    if (n === x.cie) delete estado.conteos[id]; else estado.conteos[id] = n;
    await guardarConteos();
    cerrarPanel(); vistaTurno();
  };
}
const guardarConteos = () => DB.guardarConfig('conteos', { turnoId: estado.turno && estado.turno.id, items: estado.conteos });

/* ---------- cierre y cambio de turno ---------- */

async function verificarCodigo(dep, cod) {
  const intentos = await DB.leerConfig('intentos', { fallos: 0, hasta: 0 });
  if (intentos.hasta > Date.now()) return { ok: false, msg: `Demasiados intentos. Espera ${Math.ceil((intentos.hasta - Date.now()) / 1000)} s.` };
  if (await codigoCorrecto(dep, cod)) { await DB.guardarConfig('intentos', { fallos: 0, hasta: 0 }); return { ok: true }; }
  intentos.fallos++;
  if (intentos.fallos >= MAX_FALLOS) intentos.hasta = Date.now() + Math.min(30 * 2 ** (intentos.fallos - MAX_FALLOS), 600) * 1000;
  await DB.guardarConfig('intentos', intentos);
  return { ok: false, msg: intentos.hasta > Date.now() ? `Código incorrecto. Espera ${Math.ceil((intentos.hasta - Date.now()) / 1000)} s.` : `Código incorrecto. Te quedan ${MAX_FALLOS - intentos.fallos} intento${MAX_FALLOS - intentos.fallos === 1 ? '' : 's'}.` };
}

const soloNumeros = el => { el.oninput = () => { el.value = el.value.replace(/\D/g, '').slice(0, 6); }; };
const dif = d => d === 0 ? 'Cuadra' : d > 0 ? `Sobran ${fmtPrecio(d)}` : `Faltan ${fmtPrecio(-d)}`;

/* Pantalla de quien recibe el turno. Ve lo que declaró quien salía, cuenta la caja y firma con su código.
   opciones: { titulo, intro, detalle (html con lo que declaró quien salía), declarado (centavos|null), dep (ya verificado) | deps (lista para elegir), sinSaliente, alFinal(relevo, estado, motivo) } */
function pantallaRecibir(o) {
  let bloqueado = false, rechazo = false, pedirMotivo = !!o.sinSaliente;
  const pintarPantalla = () => {
    const antes = { dep: !o.dep && $('#k-rel') ? valorSel('k-rel') : '', cod: $('#k-rcod') ? $('#k-rcod').value : '', mot: $('#k-mot') ? $('#k-mot').value : '' };
    abrirPanel(`<h2>${esc(o.titulo)}</h2>${o.intro ? `<p>${o.intro}</p>` : ''}${o.detalle || ''}
      ${o.dep ? `<p>Recibe: <b>${esc(o.dep.nombre)}</b></p>` : `<div class="campo"><span>¿Quién recibe el turno?</span>${selector('k-rel', { titulo: 'Dependiente que recibe', opciones: o.deps.map(d => d.id), etiquetas: Object.fromEntries(o.deps.map(d => [d.id, d.nombre])), vacio: 'Elige tu nombre…' })}</div>`}
      <label>Efectivo que hay en la caja (cuéntalo tú)<input id="k-rcon" inputmode="decimal" autocomplete="off" placeholder="0" value="${esc($('#k-rcon') ? $('#k-rcon').value : '')}"></label>
      ${o.dep ? '' : '<label>Tu código (6 números)<input id="k-rcod" type="password" inputmode="numeric" maxlength="6" autocomplete="off"></label>'}
      <div id="k-dif"></div>
      ${pedirMotivo ? `<label>${rechazo ? 'Motivo del rechazo' : 'Motivo'}<textarea id="k-mot" rows="3" placeholder="Explica qué pasa"></textarea></label>` : ''}
      <p class="nota" id="k-msg"></p>
      <button class="primario grande" id="k-ok" type="button">${rechazo ? 'Confirmar rechazo' : bloqueado ? 'Recibir con diferencia (en disputa)' : 'Recibir el turno'}</button>
      ${rechazo || o.sinSaliente ? '' : '<button class="sec grande" id="k-rech" type="button" style="margin-top:10px">Rechazar con motivo</button>'}
      <button class="sec grande" id="k-no" type="button" style="margin-top:10px">Cancelar</button>`);
    if (!o.dep) { enlazarSelectores($('#panel')); soloNumeros($('#k-rcod')); if (antes.dep) ponerSel('k-rel', antes.dep); $('#k-rcod').value = antes.cod; }
    if ($('#k-mot')) $('#k-mot').value = antes.mot;
    $('#k-no').onclick = () => { cerrarPanel(); if (o.alCancelar) o.alCancelar(); };
    if ($('#k-rech')) $('#k-rech').onclick = () => { rechazo = true; pedirMotivo = true; pintarPantalla(); };
    $('#k-ok').onclick = continuar;
    if (bloqueado) mostrarDif();
  };
  let contado = null;
  const mostrarDif = () => {
    $('#k-dif').innerHTML = `<div class="alerta-dif">No coincide: quien salía declaró <b>${fmtPrecio(o.declarado)}</b> y tú cuentas <b>${fmtPrecio(contado)}</b> (${esc(dif(contado - o.declarado))}). Si lo recibes así, escribe el motivo: quedará en disputa para el administrador.</div>`;
  };
  const continuar = async () => {
    const msg = t => { $('#k-msg').textContent = t; };
    const dep = o.dep || estado.dependientes.find(d => d.id === valorSel('k-rel'));
    if (!dep) return msg('Elige quién recibe el turno.');
    contado = aCentavos($('#k-rcon').value);
    if (contado == null) return msg('Escribe cuánto efectivo contaste (0 si no hay).');
    if (!o.dep) {
      const v = await verificarCodigo(dep, $('#k-rcod').value);
      if (!v.ok) { $('#k-rcod').value = ''; return msg(v.msg); }
    }
    const motivo = $('#k-mot') ? $('#k-mot').value.trim() : '';
    let estadoCierre = 'ok';
    if (o.sinSaliente) estadoCierre = 'sin_firma_saliente';
    else if (rechazo) estadoCierre = 'disputa';
    else if (o.declarado != null && contado !== o.declarado) estadoCierre = 'disputa';
    if (estadoCierre !== 'ok' && !motivo) {
      if (!pedirMotivo) { pedirMotivo = true; bloqueado = estadoCierre === 'disputa' && !rechazo; pintarPantalla(); if (bloqueado) mostrarDif(); if ($('#k-mot')) $('#k-mot').focus(); return; }
      return msg('Escribe el motivo.');
    }
    $('#k-ok').disabled = true;
    try {
      await o.alFinal({ id: dep.id, nombre: dep.nombre, contado }, estadoCierre, motivo, dep);
    } catch (e) {
      $('#k-ok').disabled = false;
      msg(e.message || 'No se pudo recibir el turno.');
    }
  };
  pintarPantalla();
}

async function entrarSesion(dep, t) {
  estado.sesion = { dependienteId: dep.id, nombre: dep.nombre, turnoId: t.id };
  estado.carrito = []; estado.guardado = null; estado.desdeVoz = false;
  estado.pestana = 'vender';
  estado.busqueda = '';
  estado.modo = await DB.leerConfig('modo_' + dep.id, 'anotar');
  estado.apodos = await DB.leerConfig('apodos', {});
  estado.voz = { texto: '', lineas: [] };
  await recargar();
}

function difsDelTurno(t) {
  const { todas } = calcularCuadre(t);
  return Object.entries(estado.conteos).map(([id, real]) => {
    const x = todas.find(r => r.p.id === id);
    return x && real !== x.cie ? { productoId: id, nombre: x.p.nombre, esperado: x.cie, real } : null;
  }).filter(Boolean);
}
const textoDif = d => { const p = estado.productos.find(x => x.id === d.productoId); const f = n => p ? cantTexto(p, n) : n + ' u'; return `debía haber ${f(d.esperado)} · hay ${f(d.real)} (${d.real < d.esperado ? 'faltan' : 'sobran'} ${f(Math.abs(d.real - d.esperado))})`; };
const detalleHTML = (contado, difs) => `<div class="tarjeta sin-clic"><b>Lo que declaró quien sale</b>
  <div class="resumen-caja"><span>Efectivo en caja</span><b>${fmtPrecio(contado)}</b></div>
  ${difs.length ? `<p class="nota">Diferencias que anotó en productos:</p><ul class="lista-simple">${difs.map(d => `<li><b>${esc(d.nombre)}</b><small>${esc(textoDif(d))}</small></li>`).join('')}</ul>` : '<p class="nota">No anotó diferencias en productos.</p>'}</div>`;

function abrirCierre() {
  const t = estado.turno;
  if (!t || !estado.sesion) return;
  const vs = estado.ventas.filter(v => v.turnoId === t.id);
  const esperado = (t.fondo || 0) + resumenVentas(vs).efectivo;
  const yo = { id: estado.sesion.dependienteId, nombre: estado.sesion.nombre };
  const paso1 = () => {
    const difs = difsDelTurno(t);
    abrirPanel(`<h2>Cerrar turno</h2>
      <div class="resumen-caja">
        <span>Para vueltos (dejado por el turno anterior)</span><b>${fmtPrecio(t.fondo || 0)}</b>
        <span>Ventas en efectivo</span><b>${fmtPrecio(resumenVentas(vs).efectivo)}</b>
        <span><b>Debería haber en caja</b></span><b>${fmtPrecio(esperado)}</b>
      </div>
      <label>Efectivo que hay en la caja (cuéntalo)<input id="k-con" inputmode="decimal" autocomplete="off" placeholder="0"></label>
      <div id="k-vivo"></div>
      ${difs.length ? `<p class="nota">Diferencias que anotaste en productos:</p><ul class="lista-simple">${difs.map(d => `<li><b>${esc(d.nombre)}</b><small>${esc(textoDif(d))}</small></li>`).join('')}</ul>` : '<p class="nota">No anotaste diferencias en productos. Si el estante no coincide con el Cuadre, cancela y toca el producto para anotarlo.</p>'}
      <p class="nota" id="k-msg"></p>
      <button class="primario grande" id="k-sig" type="button">Continuar</button>
      <button class="sec grande" id="k-no" type="button" style="margin-top:10px">Cancelar</button>`);
    $('#k-no').onclick = cerrarPanel;
    $('#k-con').oninput = () => { const c = aCentavos($('#k-con').value); $('#k-vivo').innerHTML = c == null ? '' : `<div class="${c === esperado ? 'ok-dif' : 'alerta-dif'}"><b>${esc(dif(c - esperado))}</b></div>`; };
    $('#k-sig').onclick = () => {
      const c = aCentavos($('#k-con').value);
      if (c == null) return $('#k-msg').textContent = 'Escribe cuánto efectivo hay (0 si no hay).';
      paso2(c);
    };
  };
  const paso2 = contado => {
    abrirPanel(`<h2>Arqueo de caja</h2>
      <div class="resumen-caja">
        <span>Para vueltos (turno anterior)</span><b>${fmtPrecio(t.fondo || 0)}</b>
        <span>Ventas en efectivo</span><b>${fmtPrecio(resumenVentas(vs).efectivo)}</b>
        <span><b>Debería haber</b></span><b>${fmtPrecio(esperado)}</b>
        <span><b>Hay en caja</b></span><b>${fmtPrecio(contado)}</b>
      </div>
      <div class="${contado === esperado ? 'ok-dif' : 'alerta-dif'}"><b>${esc(dif(contado - esperado))}</b></div>
      <p>Para cerrar firmas con tu código. Lo anotado no se puede cambiar después.</p>
      <label>Tu código (6 números)<input id="k-cod" type="password" inputmode="numeric" maxlength="6" autocomplete="off"></label>
      <p class="nota" id="k-msg"></p>
      <button class="primario grande" id="k-rel" type="button">Firmar y entregar a otro dependiente</button>
      <button class="sec grande" id="k-sin" type="button" style="margin-top:10px">Firmar y cerrar sin relevo (último turno)</button>
      <button class="sec grande" id="k-no" type="button" style="margin-top:10px">Cancelar</button>`);
    soloNumeros($('#k-cod'));
    $('#k-no').onclick = cerrarPanel;
    const datos = () => {
      const c = calcularCuadre(t);
      return { tabla: c.todas.filter(r => r.ini || r.ent || r.sal || r.cie).map(r => ({ productoId: r.p.id, nombre: r.p.nombre, inicio: r.ini, entrada: r.ent, salidas: r.sal, cierre: r.cie, saldo: r.saldo })), diferencias: difsDelTurno(t) };
    };
    const limpiarConteos = async () => { estado.conteos = {}; await DB.guardarConfig('conteos', null); };
    const firmar = async () => {
      const dep = estado.dependientes.find(d => d.id === yo.id);
      const v = await verificarCodigo(dep, $('#k-cod').value);
      if (!v.ok) { $('#k-cod').value = ''; $('#k-msg').textContent = v.msg; return false; }
      return true;
    };
    $('#k-sin').onclick = async () => {
      if (!(await firmar())) return;
      try {
        await DB.cerrarTurno({ turnoId: t.id, saliente: yo, contadoSaliente: contado, estado: 'pendiente', ...datos() });
        await limpiarConteos();
        cerrarPanel();
        await recargar();
        salir();
        aviso('Turno cerrado. Queda pendiente de que lo reciba el próximo dependiente.');
      } catch (e) { $('#k-msg').textContent = e.message; }
    };
    $('#k-rel').onclick = async () => {
      if (!(await firmar())) return;
      const otros = estado.dependientes.filter(d => d.activo && d.id !== yo.id);
      const deps = otros.length ? otros : estado.dependientes.filter(d => d.activo);
      pantallaRecibir({
        titulo: 'Recibir el turno', declarado: contado, deps, detalle: detalleHTML(contado, difsDelTurno(t)),
        intro: `${esc(yo.nombre)} ya firmó. Ahora quien recibe revisa, cuenta la caja y firma con su código.`,
        alCancelar: () => {},
        alFinal: async (relevo, est, motivo, depR) => {
          const r = await DB.cerrarTurno({ turnoId: t.id, saliente: yo, contadoSaliente: contado, relevo, estado: est, motivo, ...datos() });
          await limpiarConteos();
          cerrarPanel();
          await entrarSesion(depR, r.turno);
          estado.pestana = 'turno'; pintar();
          aviso(est === 'ok' ? 'Turno recibido.' : 'Turno recibido, pero queda en disputa para el administrador.');
        }
      });
    };
  };
  paso1();
}

/* ---------- bandeja de cierres para el administrador ---------- */

const ETIQUETA_CIERRE = { ok: '✔ cuadra', disputa: '⚠ en disputa', sin_firma_saliente: '⚠ sin firma de quien salía', pendiente: '⏳ esperando a quien recibe' };

function pintarBandeja() {
  const todos = estado.cierres.filter(c => !c.enviado).sort((x, y) => y.fin - x.fin);
  const listos = todos.filter(c => c.estado !== 'pendiente');
  $('#m-cierres').innerHTML = `<h3>Cierres de turno para el administrador</h3>
    ${todos.length ? `<ul class="lista-simple">${todos.map(c => `<li><b>${esc(c.saliente.nombre)}</b> · ${esc(fechaHora(c.fin))} · total ${fmtPrecio(c.totales.total)}<small>${esc(ETIQUETA_CIERRE[c.estado])}${c.motivo ? ' · ' + esc(c.motivo) : ''}</small></li>`).join('')}</ul>` : '<p class="vacio">No hay cierres por enviar.</p>'}
    ${listos.length ? `<div class="botones-sync">
      <button class="primario grande" id="c-gen" type="button">Generar archivo de cierres (${listos.length})</button></div><div id="c-arch"></div>` : ''}`;
  if (!listos.length) return;
  $('#c-gen').onclick = async () => {
    const obj = await DB.archivoCierres(estado.establecimiento, estado.version);
    const texto = JSON.stringify(obj);
    const nombre = `cierres-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`;
    $('#c-arch').innerHTML = `<p class="nota">Pásale este archivo al administrador (Bluetooth o WhatsApp). Cuando ya lo tenga, toca “Ya lo pasé”.</p>
      <button class="sec grande" id="c-desc" type="button">Descargar archivo</button>
      <button class="sec grande" id="c-comp" type="button" style="margin-top:8px">Compartir</button>
      <button class="sec grande" id="c-cop" type="button" style="margin-top:8px">Copiar texto</button>
      <button class="primario grande" id="c-hecho" type="button" style="margin-top:14px">Ya lo pasé: limpiar la bandeja</button>`;
    const archivo = () => new File([texto], nombre, { type: 'application/json' });
    $('#c-desc').onclick = () => { const u = URL.createObjectURL(new Blob([texto], { type: 'application/json' })); const l = document.createElement('a'); l.href = u; l.download = nombre; l.click(); setTimeout(() => URL.revokeObjectURL(u), 4000); };
    $('#c-comp').onclick = async () => { try { if (navigator.canShare && navigator.canShare({ files: [archivo()] })) await navigator.share({ files: [archivo()], title: nombre }); else await navigator.share({ title: nombre, text: texto }); } catch (e) { if (e.name !== 'AbortError') aviso('Este teléfono no permite compartir desde aquí. Usa Descargar o Copiar.', true); } };
    $('#c-cop').onclick = async () => { try { await navigator.clipboard.writeText(texto); aviso('Texto copiado. Pégalo en un mensaje.'); } catch (e) { aviso('No se pudo copiar. Usa Descargar.', true); } };
    $('#c-hecho').onclick = async () => {
      if (!confirm('¿El administrador ya recibió el archivo? Se quitarán estos cierres de la bandeja.')) return;
      await DB.marcarEnviados(obj.cierres.map(c => c.id));
      aviso('Bandeja limpia.');
      await recargar();
    };
  };
}
function vistaMas() {
  $('#vista').innerHTML = `<h2>Más</h2>
    <div class="tarjeta"><b>App</b><div class="stock">Versión de la app: ${APP_VERSION}</div></div>
    <div class="tarjeta"><b>Catálogo</b><div class="stock">Versión ${estado.version} · ${estado.productos.length} productos · generado ${esc(estado.catalogoFecha ? fechaHora(estado.catalogoFecha) : '—')}</div></div>
    <div id="m-cierres"></div>
    ${bloqueImportar('Actualizar catálogo')}
    <button class="sec grande" id="m-salir" style="margin-top:14px">Salir</button>`;
  enlazarImportar();
  pintarBandeja();
  $('#m-salir').onclick = salir;
}

/* ---------- importar el catálogo ---------- */

function bloqueImportar(titulo) {
  return `<h3>${esc(titulo)}</h3>
    <p class="nota">Elige el archivo que te pasó el administrador (por Bluetooth o WhatsApp). Si el archivo no se deja elegir, pega aquí su contenido.</p>
    <label>Archivo<input id="i-arch" type="file" accept=".json,application/json,text/plain"></label>
    <label>…o pega el contenido<textarea id="i-texto" rows="3" placeholder='{"app":"cafeteria-catalogo", …}'></textarea></label>
    <button class="primario grande" id="i-ok">Importar</button>`;
}

function enlazarImportar() {
  $('#i-ok').onclick = async () => {
    let texto = $('#i-texto').value.trim();
    const f = $('#i-arch').files && $('#i-arch').files[0];
    try {
      if (!texto && f) texto = await f.text();
      if (!texto) return aviso('Elige el archivo o pega su contenido.', true);
      let obj;
      try { obj = JSON.parse(texto); } catch (e) { return aviso('El archivo no se pudo leer: está incompleto o no es el archivo del administrador.', true); }
      const r = await DB.importarCatalogo(obj);
      aviso(`Catálogo importado: ${r.productos} productos, ${r.enviosNuevos} envío${r.enviosNuevos === 1 ? '' : 's'} nuevo${r.enviosNuevos === 1 ? '' : 's'}, versión ${r.version}`);
      await recargar();
      await despuesDeImportar();
    } catch (e) {
      aviso(e.message || 'No se pudo importar.', true);
    }
  };
}

/* Si quien tenía la sesión ya no existe o fue desactivado, se le saca. */
async function despuesDeImportar() {
  if (!estado.sesion) return pantallaInicio();
  const d = estado.dependientes.find(x => x.id === estado.sesion.dependienteId);
  if (!d || !d.activo) { aviso('El administrador desactivó tu usuario.', true); salir(); }
}

/* ---------- entrar y salir ---------- */

function pantallaImportarInicial() {
  $('#menu').innerHTML = '';
  $('#vista').innerHTML = `<h2>Primera vez</h2>
    <p>Esta tablet todavía no tiene el catálogo. Pídele al administrador el archivo y cárgalo aquí.</p>
    ${bloqueImportar('Cargar catálogo')}`;
  enlazarImportar();
}

async function pantallaInicio() {
  estado.sesion = null;
  estado.carrito = [];
  cerrarPanel();
  $('#barra-carrito').hidden = true;
  pintarTitulo();
  if (!estado.productos.length || !estado.catalogoFecha) return pantallaImportarInicial();
  const deps = estado.dependientes.filter(d => d.activo).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  if (!deps.length) {
    $('#vista').innerHTML = `<h2>Sin dependientes</h2><p class="vacio">El catálogo no trae dependientes activos. Pídele al administrador uno nuevo.</p>${bloqueImportar('Actualizar catálogo')}`;
    return enlazarImportar();
  }
  $('#menu').innerHTML = '';
  $('#vista').innerHTML = `<h2>Entrar</h2>
    <div class="campo"><span>¿Quién eres?</span>${selector('l-dep', { titulo: 'Dependiente', opciones: deps.map(d => d.id), etiquetas: Object.fromEntries(deps.map(d => [d.id, d.nombre])), vacio: 'Elige tu nombre…' })}</div>
    <form id="l-form">
      <label>Tu código (6 números)<input id="l-cod" type="password" inputmode="numeric" maxlength="6" autocomplete="off"></label>
      <p class="nota" id="l-msg"></p>
      <button class="primario grande" id="l-ok" type="submit">Entrar</button>
    </form>`;
  enlazarSelectores($('#vista'));
  $('#l-cod').oninput = e => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6); };
  $('#l-form').onsubmit = async ev => {
    ev.preventDefault();
    const msg = t => { $('#l-msg').textContent = t; };
    const id = valorSel('l-dep');
    if (!id) return msg('Elige tu nombre.');
    const cod = $('#l-cod').value;
    const dep = estado.dependientes.find(d => d.id === id);
    const v = await verificarCodigo(dep, cod);
    if (v.ok) return iniciarSesion(dep);
    $('#l-cod').value = '';
    msg(v.msg);
  };
}

async function iniciarSesion(dep) {
  const t = await DB.turnoAbierto();
  if (t && t.dependienteId !== dep.id) {
    // otro dependiente dejó su turno abierto: lo normal es que él lo cierre y lo entregue; si ya no está, se puede recibir con constancia
    abrirPanel(`<h2>Hay un turno abierto</h2>
      <p>El turno de <b>${esc(t.dependiente)}</b> sigue abierto. Lo normal es que ${esc(t.dependiente)} lo cierre y te lo entregue desde su sesión, con los dos códigos.</p>
      <p>Si ${esc(t.dependiente)} ya no está y no lo cerró, puedes recibirlo tú. Quedará anotado para el administrador.</p>
      <button class="primario grande" id="k-sinsal" type="button">Recibir sin la firma de ${esc(t.dependiente)}</button>
      <button class="sec grande" id="k-no" type="button" style="margin-top:10px">Cancelar</button>`);
    $('#k-no').onclick = cerrarPanel;
    $('#k-sinsal').onclick = () => pantallaRecibir({
      titulo: 'Recibir turno sin firma', dep, declarado: null, sinSaliente: true,
      intro: `${esc(t.dependiente)} no cerró su turno. Cuenta la caja y explica por qué lo recibes tú.`,
      alFinal: async (relevo, est, motivo) => {
        const c0 = calcularCuadre(t);
        const r = await DB.cerrarTurno({ turnoId: t.id, relevo, estado: 'sin_firma_saliente', motivo, tabla: c0.todas.filter(x => x.ini || x.ent || x.sal || x.cie).map(x => ({ productoId: x.p.id, nombre: x.p.nombre, inicio: x.ini, entrada: x.ent, salidas: x.sal, cierre: x.cie, saldo: x.saldo })), diferencias: [] });
        cerrarPanel();
        await entrarSesion(dep, r.turno);
      }
    });
    return;
  }
  if (t) return entrarSesion(dep, t);
  const pend = await DB.cierrePendiente();
  if (pend) {
    // el turno anterior quedó pendiente: hay que recibirlo antes de empezar
    return pantallaRecibir({
      titulo: 'Recibir el turno anterior', dep, declarado: pend.contadoSaliente, detalle: detalleHTML(pend.contadoSaliente, pend.diferencias || []),
      intro: `${esc(pend.saliente.nombre)} cerró su turno el ${esc(fechaHora(pend.fin))} y está esperando que alguien lo reciba. Revisa lo que declaró y cuenta la caja.`,
      alCancelar: () => {},
      alFinal: async (relevo, est, motivo) => {
        const r = await DB.recibirPendiente({ cierreId: pend.id, relevo, motivo, rechaza: est === 'disputa' && relevo.contado === pend.contadoSaliente });
        cerrarPanel();
        await entrarSesion(dep, r.turno);
        estado.pestana = 'turno'; pintar();
      }
    });
  }
  return entrarSesion(dep, await DB.abrirTurno({ dependienteId: dep.id, dependiente: dep.nombre, fondo: 0 }));
}

function salir() {
  estado.sesion = null;
  estado.carrito = [];
  cerrarPanel();
  pantallaInicio();
}

/* ---------- arranque ---------- */

(async () => {
  if ('serviceWorker' in navigator) {
    const habia = !!navigator.serviceWorker.controller;   // si ya había una versión, un cambio de controlador significa “hay versión nueva”
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (habia) $('#nueva-version').hidden = false; });
    navigator.serviceWorker.register('./sw.js').then(r => { r.update().catch(() => {}); }).catch(() => {});
    $('#nueva-version button').onclick = () => location.reload();
  }
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* no pasa nada */ }
  $('#btn-salir').onclick = salir;
  $('#btn-carrito').onclick = abrirCarrito;
  try {
    if (!(crypto && crypto.subtle)) {
      $('#vista').innerHTML = '<h2>No se puede abrir</h2><p>Abre la app desde su dirección https (la de siempre).</p>';
      return;
    }
    await recargar();
    await pantallaInicio();
  } catch (e) {
    $('#vista').innerHTML = `<h2>Error</h2><p>No se pudo abrir la base de datos: ${esc(e.message || e)}</p>`;
  }
})();
