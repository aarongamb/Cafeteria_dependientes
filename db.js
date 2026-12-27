/* db.js — Base de datos de la app de los dependientes (IndexedDB, funciona sin internet).
   Aquí NO hay costos, lotes ni contraseña de administrador: solo lo que hace falta para vender.

   Almacenes:
   - config        { clave, valor }   establecimiento, versionCatalogo, catalogoFecha, intentos…
   - productos     { id, nombre, categoria, formatos:[{nombre, unidades, precio|null}] }   precio en centavos
   - dependientes  { id, nombre, activo, salt, hash, iter }   (el código nunca se guarda en claro)
   - envios        { id, fecha, productoId, formato, cantidad, unidadesPor, unidades }   lo que mandó el administrador
   - ventas        { id, turnoId, fecha, dependienteId, dependiente, lineas, total, metodo, recibido?, vuelto? }
   - turnos        { id, dependienteId, dependiente, inicio, fin?, estado, … }

   El stock NUNCA se guarda: siempre se calcula (envíos − ventas). Así importar dos veces el mismo
   archivo no puede duplicar nada. */

const DB = (() => {
  const NOMBRE = 'cafeteria_dep';
  const VERSION = 1;
  const ALMACENES = ['config', 'productos', 'dependientes', 'envios', 'ventas', 'turnos'];
  const FORMATO_ARCHIVO = 1;

  let _db = null;

  function abrir() {
    if (_db) return Promise.resolve(_db);
    return new Promise((ok, mal) => {
      const rq = indexedDB.open(NOMBRE, VERSION);
      rq.onupgradeneeded = () => {
        const db = rq.result;
        if (!db.objectStoreNames.contains('config')) db.createObjectStore('config', { keyPath: 'clave' });
        if (!db.objectStoreNames.contains('productos')) db.createObjectStore('productos', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('dependientes')) db.createObjectStore('dependientes', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('envios')) db.createObjectStore('envios', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('ventas')) {
          const v = db.createObjectStore('ventas', { keyPath: 'id' });
          v.createIndex('porTurno', 'turnoId');
        }
        if (!db.objectStoreNames.contains('turnos')) db.createObjectStore('turnos', { keyPath: 'id' });
      };
      rq.onsuccess = () => { _db = rq.result; _db.onversionchange = () => { _db.close(); _db = null; }; ok(_db); };
      rq.onerror = () => mal(rq.error);
      rq.onblocked = () => mal(new Error('La base de datos está bloqueada por otra pestaña. Ciérrala.'));
    });
  }

  const pedir = rq => new Promise((ok, mal) => { rq.onsuccess = () => ok(rq.result); rq.onerror = () => mal(rq.error); });
  const terminar = tx => new Promise((ok, mal) => {
    tx.oncomplete = () => ok();
    tx.onerror = () => mal(tx.error);
    tx.onabort = () => mal(tx.error || new Error('Operación cancelada'));
  });
  const nuevoId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 10));

  async function listar(almacen) {
    const db = await abrir();
    return pedir(db.transaction(almacen).objectStore(almacen).getAll());
  }

  async function leerConfig(clave, def = null) {
    const db = await abrir();
    const r = await pedir(db.transaction('config').objectStore('config').get(clave));
    return r ? r.valor : def;
  }

  async function guardarConfig(clave, valor) {
    const db = await abrir();
    const tx = db.transaction('config', 'readwrite');
    tx.objectStore('config').put({ clave, valor });
    await terminar(tx);
  }

  /* ---------- catálogo (archivo del administrador) ---------- */

  function validarCatalogo(c) {
    const falla = m => { throw new Error('El archivo no es un catálogo válido: ' + m); };
    if (!c || typeof c !== 'object') falla('no se pudo leer.');
    if (c.app !== 'cafeteria-catalogo') falla('no es un archivo de catálogo de la cafetería (¿es el archivo de otra cosa?).');
    if (c.formato !== FORMATO_ARCHIVO) falla('es de una versión distinta de la app. Actualiza esta app y la del administrador.');
    if (!Number.isInteger(c.generado)) falla('falta la fecha.');
    for (const k of ['productos', 'dependientes', 'envios']) if (!Array.isArray(c[k])) falla('falta la lista de ' + k + '.');
    for (const p of c.productos) {
      if (!p.id || !p.nombre || !Array.isArray(p.formatos) || !p.formatos.length) falla('un producto está incompleto.');
      for (const f of p.formatos) {
        if (!f.nombre || !Number.isInteger(f.unidades) || f.unidades < 1) falla(`el formato de ${p.nombre} no es válido.`);
        if (f.precio != null && (!Number.isInteger(f.precio) || f.precio < 1)) falla(`el precio de ${p.nombre} no es válido.`);
      }
    }
    for (const d of c.dependientes) {
      if (!d.id || !d.nombre || !d.salt || !d.hash || !Number.isInteger(d.iter)) falla('un dependiente está incompleto.');
    }
    for (const e of c.envios) {
      if (!e.id || !e.productoId || !e.formato || !Number.isInteger(e.cantidad) || e.cantidad < 1 || !Number.isInteger(e.unidades) || e.unidades < 1) falla('un envío está incompleto.');
    }
  }

  /* Importa el catálogo. Productos y dependientes se reemplazan por completo; los envíos se suman
     (los que ya estaban se ignoran, así que importar el mismo archivo otra vez no cambia nada). */
  async function importarCatalogo(c) {
    validarCatalogo(c);
    const anterior = await leerConfig('catalogoFecha', 0);
    if (c.generado < anterior) {
      throw new Error(`Este archivo es más viejo (${new Date(c.generado).toLocaleString('es')}) que el catálogo que ya tienes (${new Date(anterior).toLocaleString('es')}).`);
    }
    const db = await abrir();
    const tx = db.transaction(['config', 'productos', 'dependientes', 'envios'], 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const versionAntes = await pedir(tx.objectStore('config').get('versionCatalogo'));
    await pedir(tx.objectStore('productos').clear());
    await pedir(tx.objectStore('dependientes').clear());
    c.productos.forEach(p => tx.objectStore('productos').put({ id: p.id, nombre: p.nombre, categoria: p.categoria || 'Otros', formatos: p.formatos.map(f => ({ nombre: f.nombre, unidades: f.unidades, precio: f.precio == null ? null : f.precio })) }));
    c.dependientes.forEach(d => tx.objectStore('dependientes').put({ id: d.id, nombre: d.nombre, activo: d.activo !== false, salt: d.salt, hash: d.hash, iter: d.iter }));
    const ya = new Set((await pedir(tx.objectStore('envios').getAllKeys())));
    let nuevos = 0;
    for (const e of c.envios) {
      if (ya.has(e.id)) continue;
      tx.objectStore('envios').put({ id: e.id, fecha: e.fecha, productoId: e.productoId, formato: e.formato, cantidad: e.cantidad, unidadesPor: e.unidadesPor, unidades: e.unidades });
      nuevos++;
    }
    tx.objectStore('config').put({ clave: 'establecimiento', valor: c.establecimiento || 'Cafetería' });
    tx.objectStore('config').put({ clave: 'versionCatalogo', valor: c.version || 0 });
    tx.objectStore('config').put({ clave: 'catalogoFecha', valor: c.generado });
    await fin;
    return { productos: c.productos.length, dependientes: c.dependientes.length, enviosNuevos: nuevos, version: c.version || 0, versionAntes: versionAntes ? versionAntes.valor : null };
  }

  /* ---------- turnos y ventas ---------- */

  async function turnoAbierto() {
    const ts = await listar('turnos');
    return ts.filter(t => t.estado === 'abierto').sort((a, b) => b.inicio - a.inicio)[0] || null;
  }

  async function abrirTurno({ dependienteId, dependiente, fondo }) {
    const db = await abrir();
    const tx = db.transaction('turnos', 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const abiertos = (await pedir(tx.objectStore('turnos').getAll())).filter(t => t.estado === 'abierto');
    if (abiertos.length) { tx.abort(); throw new Error('Ya hay un turno abierto.'); }
    const t = { id: nuevoId(), dependienteId, dependiente, inicio: Date.now(), estado: 'abierto', fondo: fondo || 0 };
    tx.objectStore('turnos').put(t);
    await fin;
    return t;
  }

  async function registrarVenta({ turnoId, dependienteId, dependiente, lineas, metodo, recibido }) {
    if (!Array.isArray(lineas) || !lineas.length) throw new Error('El carrito está vacío.');
    if (metodo !== 'efectivo' && metodo !== 'transferencia') throw new Error('Elige cómo pagó el cliente.');
    let total = 0;
    const limpias = lineas.map(l => {
      if (!l.productoId || !l.formato || !Number.isInteger(l.cantidad) || l.cantidad < 1 || !Number.isInteger(l.precio) || l.precio < 1 || !Number.isInteger(l.unidadesPor) || l.unidadesPor < 1) {
        throw new Error('Una línea de la venta no es válida.');
      }
      const subtotal = l.cantidad * l.precio;
      total += subtotal;
      return {
        productoId: l.productoId, nombre: l.nombre, formato: l.formato, unidadesPor: l.unidadesPor,
        cantidad: l.cantidad, precio: l.precio, unidades: l.cantidad * l.unidadesPor, subtotal,
        sinStock: !!l.sinStock
      };
    });
    const venta = { id: nuevoId(), turnoId, fecha: Date.now(), dependienteId, dependiente, lineas: limpias, total, metodo };
    if (metodo === 'efectivo' && Number.isInteger(recibido) && recibido >= total) { venta.recibido = recibido; venta.vuelto = recibido - total; }
    const db = await abrir();
    const tx = db.transaction(['ventas', 'turnos'], 'readwrite');
    const fin = terminar(tx);
    fin.catch(() => {});
    const t = await pedir(tx.objectStore('turnos').get(turnoId));
    if (!t || t.estado !== 'abierto') { tx.abort(); throw new Error('El turno no está abierto.'); }
    tx.objectStore('ventas').put(venta);
    await fin;
    return venta;
  }

  const ventasDelTurno = async turnoId => {
    const db = await abrir();
    return pedir(db.transaction('ventas').objectStore('ventas').index('porTurno').getAll(turnoId));
  };

  return {
    VERSION, FORMATO_ARCHIVO, ALMACENES,
    abrir, listar, leerConfig, guardarConfig,
    validarCatalogo, importarCatalogo,
    turnoAbierto, abrirTurno, registrarVenta, ventasDelTurno
  };
})();
