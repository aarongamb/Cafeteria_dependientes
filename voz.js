/* Entiende un pedido dictado o escrito: "tres Hollywood y una pizza, dos cajas de cerveza".
   Sin internet ni inteligencia artificial: reglas simples + comparación aproximada con el catálogo.
   Siempre devuelve líneas para REVISAR; nunca vende nada por sí solo. */
const Voz = (() => {
  const norm = t => String(t == null ? '' : t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9ñ,]+/g, ' ').replace(/\s+/g, ' ').trim();
  const NUM = { un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, veinte: 20, par: 2, pareja: 2 };
  const RELLENO = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'un', 'una', 'unos', 'unas', 'con', 'para', 'me', 'pon', 'ponme', 'dame', 'dame', 'quiero', 'ponga', 'tambien', 'favor', 'por', 'sueltos', 'suelto', 'sueltas', 'suelta', 'cigarros', 'cigarro', 'tabacos', 'tabaco', 'refrescos', 'refresco', 'cervezas', 'cerveza_', 'pizzas_']);
  const sing = w => (w.length > 3 && w.endsWith('es') && !w.endsWith('ses') ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w);

  function dist(a, b) { // distancia de edición (para "olivud" ~ "hollywood" no llega, pero "popular"/"populal" sí)
    const m = a.length, n = b.length;
    if (Math.abs(m - n) > 2) return 9;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[n];
  }
  // sonido aproximado para marcas mal oídas: h muda, v=b, ll=y, z/s/c suave, w=u/gu
  const suena = w => w.replace(/^h/, '').replace(/ll/g, 'y').replace(/v/g, 'b').replace(/z/g, 's').replace(/c([ei])/g, 's$1').replace(/qu/g, 'k').replace(/c/g, 'k').replace(/w/g, 'u').replace(/y/g, 'i').replace(/(.)\1+/g, '$1');

  function puntoPalabra(q, w) {
    if (q === w) return 1;
    if (q.length >= 3 && (w.startsWith(q) || q.startsWith(w) && w.length >= 4)) return 0.9;
    const sq = suena(q), sw = suena(w);
    if (sq === sw) return 0.9;
    const L = Math.max(q.length, w.length);
    if (L >= 5 && dist(sq, sw) <= 1) return 0.75;
    if (L >= 8 && dist(sq, sw) <= 2) return 0.6;
    return 0;
  }

  function puntuar(tokens, p) {
    const pal = norm(p.nombre).split(' ').filter(Boolean);
    if (!tokens.length || !pal.length) return 0;
    let suma = 0;
    for (const q of tokens) suma += Math.max(0, ...pal.map(w => puntoPalabra(q, w)));
    const cubierto = suma / tokens.length;   // cuánto de lo dicho encaja
    const completo = suma / pal.length;      // cuánto del nombre se dijo
    return cubierto * 0.7 + Math.min(1, completo) * 0.3;
  }

  const formatoEnTexto = (segTokens, p) => {
    // busca un formato de p mencionado ("caja", "cajetilla", "paquete"); devuelve [formato, tokensRestantes]
    for (const f of p.formatos.filter(x => x.precio != null)) {
      const fn = sing(norm(f.nombre));
      const i = segTokens.findIndex(t => sing(t) === fn);
      if (i >= 0) return [f, segTokens.filter((_, k) => k !== i)];
    }
    return [null, segTokens];
  };

  function interpretar(texto, productos, historial = {}, stock = null, apodos = {}) {
    const vendibles = productos.filter(p => p.formatos.some(f => f.precio != null));
    const bruto = norm(String(texto || '').replace(/[,;.\n]+/g, ' , '))
      .replace(/\b(mas|ademas|tambien)\b/g, ',')
      .replace(/\by\b/g, ',')
      .replace(/\b(\d+)\s*x\s*/g, '$1 ');
    const trozos = bruto.split(',').map(s => s.trim()).filter(Boolean);
    const salida = [];
    for (const trozo of trozos) {
      let toks = trozo.split(' ').filter(Boolean);
      let cantidad = 1, dijoCantidad = false;
      // cantidad: primera palabra numérica o dígitos
      const ix = toks.findIndex(t => /^\d+$/.test(t) || t in NUM);
      if (ix >= 0) { cantidad = /^\d+$/.test(toks[ix]) ? Number(toks[ix]) : NUM[toks[ix]]; dijoCantidad = true; toks = toks.filter((_, k) => k !== ix); }
      if (cantidad < 1 || cantidad > 200) cantidad = 1;
      const suelto = toks.some(t => ['suelto', 'sueltos', 'suelta', 'sueltas'].includes(t));
      const palabras = toks.filter(t => !RELLENO.has(t) || false);
      // probar con todos los productos; el formato dicho se quita antes de comparar el nombre
      let mejor = null, segundo = 0;
      // ¿algo que el dependiente ya corrigió antes? ("jolibud" = Hollywood)
      const frase = ' ' + toks.join(' ') + ' ';
      const aprendido = Object.keys(apodos).filter(k => frase.includes(' ' + k + ' ')).sort((x, y) => y.length - x.length)[0];
      const pa = aprendido && vendibles.find(p => p.id === apodos[aprendido]);
      if (pa) { mejor = { p: pa, f: formatoEnTexto(toks.filter(t => !aprendido.split(' ').includes(t)), pa)[0], s: 1 }; }
      if (!mejor) for (const p of vendibles) {
        const [f, resto] = formatoEnTexto(toks, p);
        const claves = resto.filter(t => !RELLENO.has(t) && t.length > 1);
        let s = puntuar(claves.length ? claves : palabras, p);
        if (stock && s > 0.3) s += (stock[p.id] || 0) > 0 ? 0.05 : -0.08;   // con existencias gana; agotado solo si no hay otra
        if (!mejor || s > mejor.s) { if (mejor) segundo = Math.max(segundo, mejor.s); mejor = { p, f, s }; }
        else segundo = Math.max(segundo, s);
      }
      if (!mejor || mejor.s < 0.45) { salida.push({ texto: trozo, cantidad, estado: 'no' }); continue; }
      const { p } = mejor;
      let f = mejor.f, estado = 'ok';
      if (!f) {
        const vend = p.formatos.filter(x => x.precio != null);
        const menor = [...vend].sort((a, b) => a.unidades - b.unidades)[0];
        const hist = historial[p.id];
        if (suelto) f = menor;
        else if (vend.length === 1) f = vend[0];
        else {
          const usado = hist && vend.find(x => x.nombre === hist);
          f = usado || menor; estado = 'supuesto';
        }
      }
      if (mejor.s < 0.7 || mejor.s - segundo < 0.08) estado = estado === 'ok' ? 'dudoso' : estado;
      salida.push({ texto: trozo, productoId: p.id, formato: f.nombre, cantidad, estado, dijoCantidad });
    }
    // juntar líneas iguales
    const juntas = [];
    for (const l of salida) {
      const g = l.productoId && juntas.find(x => x.productoId === l.productoId && x.formato === l.formato);
      if (g) g.cantidad += l.cantidad; else juntas.push(l);
    }
    return juntas;
  }
  /* quita repeticiones seguidas que mete el reconocedor ("una cajetilla una cajetilla una cajetilla" → una vez).
     Solo si algo se repite 3 veces o más seguidas, para no borrar pedidos reales como "dos dos". */
  function limpiar(texto) {
    let w = String(texto || '').split(/\s+/).filter(Boolean);
    for (let n = 6; n >= 1; n--) {
      for (let i = 0; i + 3 * n <= w.length; i++) {
        let veces = 1;
        while (i + (veces + 1) * n <= w.length && w.slice(i, i + n).join(' ').toLowerCase() === w.slice(i + veces * n, i + (veces + 1) * n).join(' ').toLowerCase()) veces++;
        if (veces >= 3) { w.splice(i + n, (veces - 1) * n); }
      }
    }
    return w.join(' ');
  }
  // palabras “que identifican” lo dicho: sin cantidad, sin relleno y sin el nombre del formato
  function clave(texto, p) {
    // solo lo que NO se parece al nombre del producto: es lo que el reconocedor oyó mal ("miami" para "mayabe")
    const fs = new Set(p.formatos.map(f => sing(norm(f.nombre))));
    const pal = norm(p.nombre).split(' ').filter(Boolean);
    return norm(texto).split(' ').filter(t => t && !/^\d+$/.test(t) && !(t in NUM) && !RELLENO.has(t) && !fs.has(sing(t))
      && !pal.some(w => puntoPalabra(t, w) >= 0.6)).join(' ');
  }
  return { interpretar, norm, limpiar, clave };
})();
if (typeof module !== 'undefined') module.exports = Voz;
