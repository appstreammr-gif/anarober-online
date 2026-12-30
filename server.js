const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const fetch = require('node-fetch');
const PUERTO = process.env.PORT || 8080;

// 📂 RUTAS — FUNCIONA EN COMPU Y EN LA NUBE
const RAIZ = __dirname;  // ✅ Usa la carpeta donde está este archivo
const CARPETA_PANTALLAS = RAIZ;
const CARPETA_FOTOS = path.join(RAIZ, 'fotos_vuelos');
const ARCHIVO_DATOS = path.join(RAIZ, 'vuelos_fuente.json');
const ARCHIVO_PROTEGIDAS = path.join(RAIZ, 'posiciones_protegidas.json');

// 🟢 COREFIRE CLOUD
const CARPETA_COREFIRE = path.join(RAIZ, 'corefire');
const CARPETA_SUBIDAS = path.join(CARPETA_COREFIRE, 'uploads');
const ARCHIVO_COREFIRE = path.join(CARPETA_COREFIRE, 'archivos.json');
const ARCHIVO_FRAGMENTOS = path.join(CARPETA_COREFIRE, 'fragmentos.json');


// ✅ TAMS
const URL_ARRIBOS = 'https://api.tams.com.ar/api/Organismos/GetVuelos?id_arpt=AEP&id_airline=AR&terminal=A&tiempo_antes=-2&est_vuelos=TODOS&movtp=A';
const URL_SALIDAS = 'https://api.tams.com.ar/api/Organismos/GetVuelos?id_arpt=AEP&id_airline=AR&terminal=A&tiempo_antes=-2&est_vuelos=TODOS&movtp=D';

let arribosTAMS = [];
let salidasTAMS = [];
let asignacionesGuardadas = {};

[RAIZ, CARPETA_PANTALLAS, CARPETA_FOTOS, CARPETA_COREFIRE, CARPETA_SUBIDAS].forEach(c => {
  if (!fs.existsSync(c)) fs.mkdirSync(c, { recursive: true });
});

let vuelos = [];
let vuelosOcultos = new Set();
let posicionesProtegidas = {};
let archivosCorefire = [];
let fragmentosSubida = {};

// ✅ FORMATEAR HORA DE FORMA SEGURA
function formatearHora(fechaISO) {
  if (!fechaISO) return '—';
  try {
    const fecha = new Date(fechaISO);
    if (isNaN(fecha.getTime())) return '—';
    return fecha.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '—';
  }
}

function normalizarMat(mat) {
  return String(mat || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// ✅ BUSCAR VUELO COMPAÑERO — VERSIÓN SIMPLE Y SEGURA
function buscarVueloCompania(vuelo, esArribo) {
  const listaDestino = esArribo ? salidasTAMS : arribosTAMS;
  if (!Array.isArray(listaDestino)) return null;

  const matricula = normalizarMat(vuelo && (vuelo.ID_REG || vuelo.matricula));
  if (!matricula) return null;

  return listaDestino.find(v => normalizarMat(v && (v.ID_REG || v.matricula)) === matricula) || null;
}

// ✅ COMPLETAR PAR ARRIBO / SALIDA Y HORAS DESDE TAMS SIN PISAR DATOS YA PRESENTES
function enriquecerVueloConRotacion(vuelo) {
  if (!vuelo || typeof vuelo !== 'object') return vuelo;
  const mat = normalizarMat(vuelo.matricula || vuelo.ID_REG);
  if (!mat) return vuelo;

  const arrTams = arribosTAMS.find(v => normalizarMat(v.ID_REG) === mat) || null;
  const salTams = salidasTAMS.find(v => normalizarMat(v.ID_REG) === mat) || null;
  const esArr = vuelo.esArribo === true || /^(ARRIBO|ARR)$/i.test(String(vuelo.tipo || '').trim());

  const nroArribo = vuelo.nroArribo || (arrTams && arrTams.FLIGHT) || (esArr ? (vuelo.nroVuelo || vuelo.vuelo) : '') || '';
  const nroSalida = vuelo.nroSalida || vuelo.vueloSalida || (salTams && salTams.FLIGHT) || (!esArr ? (vuelo.nroVuelo || vuelo.vuelo) : '') || '';

  const previstaSalida = vuelo.DT_ETDA || (salTams && (salTams.DT_ETDA || salTams.DT_STDA)) || vuelo.previstaSalida || '';
  const realSalida = vuelo.DT_ATDA || (salTams && salTams.DT_ATDA) || vuelo.realSalida || '';

  return {
    ...vuelo,
    matricula: vuelo.matricula || mat,
    rotacionId: vuelo.rotacionId || mat,
    nroArribo: nroArribo || vuelo.nroArribo || '',
    nroSalida: nroSalida || vuelo.nroSalida || '',
    vueloSalida: vuelo.vueloSalida || nroSalida || '',
    DT_ETDA: previstaSalida || vuelo.DT_ETDA || '',
    DT_ATDA: realSalida || vuelo.DT_ATDA || '',
    STA: vuelo.STA || (arrTams && (arrTams.DT_STA || arrTams.STA)) || '',
    STD: vuelo.STD || (salTams && (salTams.DT_STDA || salTams.STD)) || ''
  };
}

function construirCatalogoRotaciones() {
  const mapa = {};
  const registrar = (v, esArr) => {
    const mat = normalizarMat(v.ID_REG);
    if (!mat) return;
    mapa[mat] = mapa[mat] || { arribo: '', salida: '', DT_ETDA: '', DT_ATDA: '', STA: '', STD: '' };
    if (esArr) {
      mapa[mat].arribo = v.FLIGHT || mapa[mat].arribo;
      mapa[mat].STA = formatearHora(v.DT_STA) !== '—' ? formatearHora(v.DT_STA) : mapa[mat].STA;
    } else {
      mapa[mat].salida = v.FLIGHT || mapa[mat].salida;
      mapa[mat].STD = formatearHora(v.DT_STDA) !== '—' ? formatearHora(v.DT_STDA) : mapa[mat].STD;
      const prev = formatearHora(v.DT_ETDA || v.DT_STDA);
      const real = formatearHora(v.DT_ATDA);
      if (prev !== '—') mapa[mat].DT_ETDA = prev;
      if (real !== '—') mapa[mat].DT_ATDA = real;
    }
  };
  arribosTAMS.forEach(v => registrar(v, true));
  salidasTAMS.forEach(v => registrar(v, false));
  return mapa;
}

// ✅ JUNTAR ARRIBOS Y SALIDAS PARA ANAROBER — CORREGIDA Y COMPLETA
function emitirVuelosVectra() {
  const todos = [];

  arribosTAMS.forEach(v => {
    const id = 'A-' + v.ID_OP_FLIGHT;
    const salidaCompania = buscarVueloCompania(v, true);
    todos.push({
      idVuelo: id,
      rotacionId: normalizarMat(v.ID_REG) || id,
      nroArribo: v.FLIGHT || '—',
      nroSalida: salidaCompania ? salidaCompania.FLIGHT : '—',
      vuelo: v.FLIGHT || '—',
      vueloSalida: salidaCompania ? salidaCompania.FLIGHT : '—',
      matricula: v.ID_REG || '—',
      posicion: v.STAND || '—',
      tipo: 'ARRIBO',
      esArribo: true,
      encargado: asignacionesGuardadas[id] || '',
      origen: v.ID_ARPT_DEST_ORIG || '—',
      destino: salidaCompania ? salidaCompania.ID_ARPT_DEST_ORIG : '—',
      prevista: formatearHora(v.DT_STDA),
      real: formatearHora(v.DT_ATDA),
      previstaSalida: salidaCompania ? formatearHora(salidaCompania.DT_STDA) : '—',
      realSalida: salidaCompania ? formatearHora(salidaCompania.DT_ETDA) : '—',
      DT_ETDA: salidaCompania ? formatearHora(salidaCompania.DT_ETDA || salidaCompania.DT_STDA) : '',
      DT_ATDA: salidaCompania ? formatearHora(salidaCompania.DT_ATDA) : '',
      cinta: v.BELT || '—',
      puerta: salidaCompania ? salidaCompania.GATE : '—'
    });
  });

  salidasTAMS.forEach(v => {
    const id = 'D-' + v.ID_OP_FLIGHT;
    const arriboCompania = buscarVueloCompania(v, false);
    todos.push({
      idVuelo: id,
      rotacionId: normalizarMat(v.ID_REG) || id,
      nroArribo: arriboCompania ? arriboCompania.FLIGHT : '—',
      nroSalida: v.FLIGHT || '—',
      vuelo: arriboCompania ? arriboCompania.FLIGHT : '—',
      vueloSalida: v.FLIGHT || '—',
      matricula: v.ID_REG || '—',
      posicion: v.STAND || '—',
      tipo: 'SALIDA',
      esArribo: false,
      encargado: asignacionesGuardadas[id] || '',
      origen: arriboCompania ? arriboCompania.ID_ARPT_DEST_ORIG : '—',
      destino: v.ID_ARPT_DEST_ORIG || '—',
      prevista: arriboCompania ? formatearHora(arriboCompania.DT_STDA) : '—',
      real: arriboCompania ? formatearHora(arriboCompania.DT_ATDA) : '—',
      previstaSalida: formatearHora(v.DT_STDA),
      realSalida: formatearHora(v.DT_ETDA),
      DT_ETDA: formatearHora(v.DT_ETDA || v.DT_STDA),
      DT_ATDA: formatearHora(v.DT_ATDA),
      cinta: arriboCompania ? arriboCompania.BELT : '—',
      puerta: v.GATE || '—'
    });
  });

  io.emit('vuelos_vectra', todos);
  io.emit('catalogoVuelos', construirCatalogoRotaciones());
  console.log('📡 Enviados al ANAROBER:', todos.length, 'vuelos');
}

// ✅ ACTUALIZAR DATOS DE TAMS
async function actualizarTAMS() {
  try {
    console.log('\n🔄 Consultando TAMS...');
    const res1 = await fetch(URL_ARRIBOS);
    arribosTAMS = await res1.json();
    const res2 = await fetch(URL_SALIDAS);
    salidasTAMS = await res2.json();
    console.log(`✅ ARRIBOS: ${arribosTAMS.length} | SALIDAS: ${salidasTAMS.length}`);

    emitirVuelosVectra();
  } catch (e) {
    console.error('❌ Error consultando TAMS:', e.message);
  }
}

// ✅ NORMALIZAR POSICIÓN
function normalizarPosicion(pos) {
  return String(pos || '').trim().toUpperCase().replace(/^0+/, '');
}

// ✅ CARGAR POSICIONES PROTEGIDAS
function cargarProtegidas() {
  try {
    if (fs.existsSync(ARCHIVO_PROTEGIDAS)) {
      const datos = fs.readFileSync(ARCHIVO_PROTEGIDAS, 'utf8');
      posicionesProtegidas = JSON.parse(datos);
      console.log(`✅ Cargadas ${Object.keys(posicionesProtegidas).length} posiciones protegidas`);
    }
  } catch (e) {
    console.log('⚠️ Sin posiciones protegidas todavía');
    posicionesProtegidas = {};
  }
}

// ✅ GUARDAR POSICIONES PROTEGIDAS
function guardarProtegidas() {
  try {
    fs.writeFileSync(ARCHIVO_PROTEGIDAS, JSON.stringify(posicionesProtegidas, null, 2), 'utf8');
  } catch (e) {}
}

// ✅ LIBERAR POSICIÓN cuando llega vuelo nuevo distinto
function liberarSiVueloNuevo(posicion, matNueva) {
  const posNorm = normalizarPosicion(posicion);
  const matProtegida = posicionesProtegidas[posNorm]?.matricula;

  if (!matProtegida) return false;

  if (matNueva !== '' && matNueva !== matProtegida) {
    console.log(`✅ LIBERADA: Posición ${posicion} — lista para el vuelo nuevo ${matNueva}`);
    delete posicionesProtegidas[posNorm];
    guardarProtegidas();
    return true;
  } else if (matNueva === matProtegida) {
    console.log(`ℹ️ Posición ${posicion}: sigue siendo ${matNueva} — no se libera`);
  }
  return false;
}

// ✅ CARGAR VUELOS
function cargarVuelos() {
  try {
    if (fs.existsSync(ARCHIVO_DATOS)) {
      const datos = fs.readFileSync(ARCHIVO_DATOS, 'utf8');
      JSON.parse(datos);
      console.log(`✅ Archivo de historial verificado`);
      vuelos = [];
    } else {
      console.log('⚠️ Archivo de historial no encontrado');
      vuelos = [];
    }
  } catch (e) {
    console.log('⚠️ Error al leer historial:', e.message);
    vuelos = [];
  }
}

// ✅ GUARDAR VUELOS EN HISTORIAL SIN DUPLICADOS
function guardarVuelos() {
  try {
    let historialAnterior = { vuelos: [] };
    if (fs.existsSync(ARCHIVO_DATOS)) {
      const contenidoAnterior = fs.readFileSync(ARCHIVO_DATOS, 'utf8');
      historialAnterior = JSON.parse(contenidoAnterior) || { vuelos: [] };
    }

    const matriculasGuardadas = new Set(
      historialAnterior.vuelos.map(v => `${v.nroVuelo || v.vuelo || ''}-${v.fecha || ''}`)
    );

    vuelos.forEach(v => {
      const clave = `${v.nroVuelo || v.vuelo || ''}-${v.fecha || ''}`;
      if (!matriculasGuardadas.has(clave)) {
        historialAnterior.vuelos.push(v);
      }
    });

    fs.writeFileSync(ARCHIVO_DATOS, JSON.stringify(historialAnterior, null, 2), 'utf8');
    console.log(`💾 Historial guardado: ${historialAnterior.vuelos.length} vuelos en total`);
  } catch (e) {
    console.log('⚠️ Error guardando:', e.message);
  }
}

// ✅ LISTAR FOTOS
function listarFotosVuelo(nroVuelo) {
  if (!fs.existsSync(CARPETA_FOTOS)) return [];
  const archivos = fs.readdirSync(CARPETA_FOTOS);
  const nroLimpio = String(nroVuelo || '').trim().replace(/[<>:"/\\|?*]/g, '_');
  
  if (!nroLimpio) return [];
  
  // Busca cualquier foto que EMPIECE con el número del vuelo
  return archivos
    .filter(n => n.toLowerCase().startsWith(nroLimpio.toLowerCase() + '_'))
    .sort()
    .map(n => `/foto/${encodeURIComponent(n)}`);
}


// ✅ NORMALIZAR FECHA
function normalizarFecha(fecha) {
  if (!fecha) return null;
  const partes = fecha.trim().split(/[-/]/);
  if (partes.length === 3 && partes[0].length === 2) {
    return `${partes[2]}-${partes[1]}-${partes[0]}`;
  }
  return fecha;
}

// 💚 DEVOLVER VALOR O "—"
function val(v, ...campos) {
  for (const c of campos) {
    const valor = v[c];
    if (valor !== undefined && valor !== null && valor !== '' && valor !== '—' && valor !== 'undefined') {
      return valor;
    }
  }
  return '—';
}

// ✅ PROCESAR CONSULTA
function procesarConsulta(textoConsulta) {
  let todosLosVuelos = [];
  try {
    if (fs.existsSync(ARCHIVO_DATOS)) {
      const datos = fs.readFileSync(ARCHIVO_DATOS, 'utf8');
      const json = JSON.parse(datos);
      todosLosVuelos = json.vuelos || json || [];
    }
  } catch (e) {
    return `\n----------------------------------------\n❌ No se pudo leer el historial\n----------------------------------------\n`;
  }

  const partes = textoConsulta.trim().split(/\s+/);
  let fechaInicio = null, fechaFin = null, matricula = null;

  if (partes.length >= 1) {
    const f1 = normalizarFecha(partes[0]);
    if (f1) fechaInicio = f1;
  }
  if (partes.length >= 2) {
    const f2 = normalizarFecha(partes[1]);
    if (f2) fechaFin = f2;
    else if (!matricula) matricula = partes[1].toUpperCase();
  }
  if (partes.length >= 3 && !matricula) {
    matricula = partes[2].toUpperCase();
  }

  const fechaFinReal = fechaFin || fechaInicio;
  const coincidentes = todosLosVuelos.filter(v => {
    const fechaVuelo = v.fecha;
    const coincideFecha = !fechaInicio || (fechaVuelo >= fechaInicio && fechaVuelo <= fechaFinReal);
    const coincideMatricula = !matricula ||
      String(v.matricula || '').toUpperCase() === matricula ||
      String(v.matricula || '').replace(/-/g, '').toUpperCase() === matricula;
    return coincideFecha && coincideMatricula;
  });

  if (coincidentes.length === 0) {
    return `\n----------------------------------------\n📭 No se encontraron vuelos\n   Fecha: ${fechaInicio || 'Todas'}\n   Matrícula: ${matricula || 'Todas'}\n----------------------------------------\n`;
  }

  let salida = `\n========================================\n📋 Vuelos encontrados — TOTAL: ${coincidentes.length}\n   Fecha: ${fechaInicio || 'Todas'}${fechaFin ? ' al ' + fechaFin : ''}\n   Matrícula: ${matricula || 'Todas'}\n========================================\n`;
  coincidentes.forEach(v => {
    const nro = val(v, 'nroVuelo', 'vuelo');
    const mat = val(v, 'matricula');
    const pos = val(v, 'posicion');
    const encargado = val(v, 'encargadoAsignado', 'encargado');
    const obs = val(v, 'comentario', 'IMP');
    const horaSalida = val(v, 'horaSalida', 'STD');
    const horaSubida = val(v, 'horaSubida');
    const horaBajada = val(v, 'horaBajada');
    const horaArribo = val(v, 'STA', 'horaArribo', 'ETA');
    const esArribo = v.esArribo === true;

    if (!esArribo) {
      salida += `\n--- SALIDA ---\nN° Vuelo:     ${nro}\nMatrícula:   ${mat}\nPosición:    ${pos}\nEncargado:   ${encargado}\nHora Salida: ${horaSalida}\nHora Subida: ${horaSubida}\nHora Bajada: ${horaBajada}\nComentario:  ${obs}\n`;
    }
    if (esArribo) {
      salida += `\n--- ARRIBO ---\nN° Vuelo:     ${nro}\nMatrícula:   ${mat}\nPosición:    ${pos}\nEncargado:   ${encargado}\nHora Arribo: ${horaArribo}\nComentario:  ${obs}\n`;
    }
  });
  salida += `========================================\n`;
  return salida;
}

// 🟢 COREFIRE CLOUD — FUNCIONES
function sanitizarNombreArchivo(nombre) {
  const base = path.basename(String(nombre || 'archivo.bin'));
  const limpio = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return limpio || 'archivo.bin';
}

function cargarCorefire() {
  try {
    if (fs.existsSync(ARCHIVO_COREFIRE)) {
      const parsed = JSON.parse(fs.readFileSync(ARCHIVO_COREFIRE, 'utf8'));
      archivosCorefire = Array.isArray(parsed) ? parsed : [];
    }
    if (fs.existsSync(ARCHIVO_FRAGMENTOS)) {
      const parsedFrag = JSON.parse(fs.readFileSync(ARCHIVO_FRAGMENTOS, 'utf8'));
      fragmentosSubida = parsedFrag && typeof parsedFrag === 'object' ? parsedFrag : {};
    }
  } catch (e) {
    archivosCorefire = [];
    fragmentosSubida = {};
  }
}

function guardarCorefire() {
  fs.writeFileSync(ARCHIVO_COREFIRE, JSON.stringify(archivosCorefire, null, 2), 'utf8');
  const metaFragmentos = {};
  for (const [id, data] of Object.entries(fragmentosSubida || {})) {
    metaFragmentos[id] = {
      name: data.name,
      size: data.size,
      totalChunks: data.totalChunks,
      note: data.note || '',
      completedChunks: Object.keys(data.chunks || {}).map(n => Number(n))
    };
  }
  fs.writeFileSync(ARCHIVO_FRAGMENTOS, JSON.stringify(metaFragmentos, null, 2), 'utf8');
}

function calcularSHA256(ruta) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(ruta);
    rs.on('error', reject);
    rs.on('data', chunk => hash.update(chunk));
    rs.on('end', () => resolve(hash.digest('hex')));
  });
}

function manejarCorefire(req, res) {
  const urlObj = new URL(req.url, 'http://localhost');
  const pathname = urlObj.pathname;

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    let cuerpo = [];
    req.on('data', t => cuerpo.push(t));
    req.on('end', () => {
      try {
        const datos = JSON.parse(Buffer.concat(cuerpo).toString());
        if (String(datos.user || '').trim().toUpperCase() === 'CRS UNO') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, token: 'corefire-token-crsuno', user: 'CRS UNO' }));
        }
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Inválido' }));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Error' }));
      }
    });
    return true;
  }

  if (pathname === '/api/auth/register' && req.method === 'POST') {
    let cuerpo = [];
    req.on('data', t => cuerpo.push(t));
    req.on('end', () => {
      try {
        const datos = JSON.parse(Buffer.concat(cuerpo).toString());
        if (String(datos.user || '').trim().toUpperCase() === 'CRS UNO' && String(datos.pass || '').length >= 6) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, token: 'corefire-token-crsuno', user: 'CRS UNO' }));
        }
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Solo se permite el usuario CRS UNO con contraseña mín. 6 caracteres' }));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Error' }));
      }
    });
    return true;
  }

  if (pathname === '/api/files' && req.method === 'GET') {
    const busqueda = (urlObj.searchParams.get('q') || '').toLowerCase();
    const filtrados = archivosCorefire.filter(f =>
      String(f.name || '').toLowerCase().includes(busqueda) ||
      String(f.originalName || '').toLowerCase().includes(busqueda) ||
      (f.note && String(f.note).toLowerCase().includes(busqueda))
    );
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(filtrados));
    return true;
  }

  if (pathname === '/api/upload/init' && req.method === 'POST') {
    let cuerpo = [];
    req.on('data', t => cuerpo.push(t));
    req.on('end', () => {
      try {
        const datos = JSON.parse(Buffer.concat(cuerpo).toString());
        const uploadId = crypto.randomUUID();
        const safeName = sanitizarNombreArchivo(datos.name);
        const totalChunks = Math.max(1, parseInt(datos.totalChunks, 10) || 1);
        const tmpDir = path.join(CARPETA_SUBIDAS, `tmp_${uploadId}`);
        fs.mkdirSync(tmpDir, { recursive: true });

        fragmentosSubida[uploadId] = {
          name: safeName,
          size: Number(datos.size) || 0,
          totalChunks,
          note: String(datos.note || ''),
          tmpDir,
          chunks: {}
        };
        guardarCorefire();

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ uploadId }));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Error al iniciar subida' }));
      }
    });
    return true;
  }

  const chunkMatch = pathname.match(/^\/api\/upload\/([^/]+)\/chunk\/(\d+)$/);
  if (chunkMatch && req.method === 'PUT') {
    const uploadId = chunkMatch[1];
    const idx = parseInt(chunkMatch[2], 10);
    const subida = fragmentosSubida[uploadId];

    if (!subida) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Subida no encontrada' }));
    }

    const tmpDir = subida.tmpDir || path.join(CARPETA_SUBIDAS, `tmp_${uploadId}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    const partPath = path.join(tmpDir, `chunk_${idx}.part`);
    const ws = fs.createWriteStream(partPath);

    let respondido = false;
    const responderError = (codigo, msg) => {
      if (respondido) return;
      respondido = true;
      res.writeHead(codigo, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: msg }));
    };

    req.on('error', () => { ws.destroy(); responderError(500, 'Error recibiendo fragmento'); });
    ws.on('error', () => responderError(500, 'Error escribiendo fragmento en disco'));
    ws.on('finish', () => {
      if (respondido) return;
      respondido = true;
      subida.chunks[idx] = partPath;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });

    req.pipe(ws);
    return true;
  }

  const completeMatch = pathname.match(/^\/api\/upload\/([^/]+)\/complete$/);
  if (completeMatch && req.method === 'POST') {
    const uploadId = completeMatch[1];
    const subida = fragmentosSubida[uploadId];

    if (!subida) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Subida no encontrada' }));
    }

    const tmpDir = subida.tmpDir || path.join(CARPETA_SUBIDAS, `tmp_${uploadId}`);
    const totalChunks = Math.max(1, parseInt(subida.totalChunks, 10) || 1);

    for (let i = 0; i < totalChunks; i++) {
      const partPath = path.join(tmpDir, `chunk_${i}.part`);
      if (!fs.existsSync(partPath)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: `Falta el fragmento ${i}` }));
      }
    }

    const finalName = `${Date.now()}_${subida.name}`;
    const rutaArchivo = path.join(CARPETA_SUBIDAS, finalName);
    const out = fs.createWriteStream(rutaArchivo);

    (async () => {
      try {
        for (let i = 0; i < totalChunks; i++) {
          const partPath = path.join(tmpDir, `chunk_${i}.part`);
          await new Promise((resolve, reject) => {
            const rs = fs.createReadStream(partPath);
            rs.on('error', reject);
            out.on('error', reject);
            rs.on('end', resolve);
            rs.pipe(out, { end: false });
          });
        }

        await new Promise((resolve, reject) => {
          out.on('error', reject);
          out.on('finish', resolve);
          out.end();
        });

        fs.rmSync(tmpDir, { recursive: true, force: true });

        const sha256 = await calcularSHA256(rutaArchivo);
        const stat = fs.statSync(rutaArchivo);
        const nuevo = {
          id: crypto.randomUUID(),
          name: finalName,
          originalName: subida.name,
          size: stat.size,
          note: subida.note || '',
          sha256,
          downloads: 0
        };

        archivosCorefire.push(nuevo);
        delete fragmentosSubida[uploadId];
        guardarCorefire();

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ file: nuevo }));
      } catch (e) {
        try { out.destroy(); } catch {}
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Error al ensamblar archivo: ' + e.message }));
      }
    })();
    return true;
  }

  const dlMatch = pathname.match(/^\/download\/([^/]+)$/);
  if (dlMatch && req.method === 'GET') {
    const id = dlMatch[1];
    const archivo = archivosCorefire.find(f => f.id === id);
    if (!archivo) { res.writeHead(404); return res.end('No encontrado'); }
    const ruta = path.join(CARPETA_SUBIDAS, path.basename(archivo.name));
    if (!fs.existsSync(ruta)) { res.writeHead(404); return res.end('Archivo no encontrado en disco'); }
    archivo.downloads = (archivo.downloads || 0) + 1;
    guardarCorefire();
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(archivo.originalName || archivo.name)}"`
    });
    fs.createReadStream(ruta).pipe(res);
    return true;
  }

  const delMatch = pathname.match(/^\/api\/files\/([^/]+)$/);
  if (delMatch && req.method === 'DELETE') {
    const id = delMatch[1];
    const idx = archivosCorefire.findIndex(f => f.id === id);
    if (idx === -1) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'No encontrado' })); }
    const ruta = path.join(CARPETA_SUBIDAS, path.basename(archivosCorefire[idx].name));
    if (fs.existsSync(ruta)) fs.unlinkSync(ruta);
    archivosCorefire.splice(idx, 1);
    guardarCorefire();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }

  return false;
}

cargarVuelos();
cargarProtegidas();
cargarCorefire();

function visibles() {
  return vuelos
    .filter(v => !vuelosOcultos.has(String(v.nroVuelo || v.vuelo || '').trim()))
    .map(v => {
      const enriquecido = enriquecerVueloConRotacion(v);
      return { ...enriquecido, fotos: listarFotosVuelo(enriquecido.nroVuelo || enriquecido.vuelo) };
    });
}

// 🌐 SERVIDOR HTTP
const servidor = http.createServer((req, res) => {
  if (manejarCorefire(req, res)) return;

  if (req.url.includes('mensaje_actual.json')) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ texto: '', remitente: '', destino: '' }));
  }
  if (req.url === '/config.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    return res.end(`const DIRECCION_BASE = '';`);
  }
  if (req.url.startsWith('/catalogo_rotaciones.json') && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(construirCatalogoRotaciones()));
  }
  if (req.url.startsWith('/subir-foto') && req.method === 'POST') {
    const partes = req.url.split('?vuelo=');
    const nroVuelo = partes[1] || 'foto';
    let cuerpo = [];
    req.on('data', t => cuerpo.push(t));
    req.on('end', () => {
      const nombre = `${nroVuelo.replace(/[<>:"/\\|?*]/g, '_')}_${Date.now()}.jpg`;
      fs.writeFileSync(path.join(CARPETA_FOTOS, nombre), Buffer.concat(cuerpo));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    return;
  }
if (req.url.startsWith('/foto/')) {
  const nombreArchivo = decodeURIComponent(req.url.replace('/foto/', ''));
  const soloNombre = path.basename(nombreArchivo);
  const ruta = path.join(CARPETA_FOTOS, soloNombre);
  
  if (fs.existsSync(ruta) && fs.statSync(ruta).isFile()) {
    res.writeHead(200, { 'Content-Type': 'image/jpeg' });
    return fs.createReadStream(ruta).pipe(res);
  }
  console.log('❌ Foto no encontrada:', soloNombre);
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  return res.end('Foto no encontrada');
}


  if (req.url === '/api/vuelos-activos') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(visibles()));
  }
  if (req.url === '/arribos_json' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(arribosTAMS));
  }
  if (req.url === '/salidas_json' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(salidasTAMS));
  }
  if (req.url.startsWith('/api/fotos/')) {
    const nro = decodeURIComponent(req.url.replace('/api/fotos/', ''));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ vuelo: nro, fotos: listarFotosVuelo(nro) }));
  }

  let ruta = req.url === '/' ? '/menu_anarober.html' : req.url;
  const ext = path.extname(ruta).toLowerCase();
  const tipos = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg'
  };
  const archivo = path.join(CARPETA_PANTALLAS, ruta.replace(/^\//, ''));
  fs.readFile(archivo, (err, contenido) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('No: ' + ruta);
    }
    res.writeHead(200, { 'Content-Type': tipos[ext] || 'application/octet-stream' });
    res.end(contenido);
  });
});

// ⚡ SOCKET.IO
const io = new Server(servidor, { cors: { origin: '*' } });

io.on('connection', (socket) => {
  console.log('🔌 Conectado:', socket.id);
  const lista = visibles();
  socket.emit('listaVuelos', lista);
  socket.emit('vuelosActualizados', { vuelos: lista, protegidas: posicionesProtegidas });
  socket.emit('catalogoVuelos', construirCatalogoRotaciones());

  emitirVuelosVectra();

  socket.on('pedirCatalogoVuelos', () => {
    socket.emit('catalogoVuelos', construirCatalogoRotaciones());
  });

  socket.on('pedirEstadoMapa', () => {
    socket.emit('estadoMapa', { vuelos: visibles(), protegidas: posicionesProtegidas });
  });

  socket.on('vueloLimpio', (datos) => {
    const { posicion, matricula, horaLimpieza } = datos;
    posicionesProtegidas[posicion] = { matricula, horaLimpieza };
    guardarProtegidas();
    io.emit('protegidasActualizadas', posicionesProtegidas);
  });

  socket.on('listar-fotos', (nro) => {
    socket.emit('fotos-vuelo', { vuelo: nro, fotos: listarFotosVuelo(nro) });
  });

  socket.on('consulta_fecha', (texto) => {
    socket.emit('respuesta_consola', procesarConsulta(texto));
  });

  socket.on('asignar_lote', (datos) => {
    console.log('📤 Asignando lote:', datos.idsVuelos.length, 'vuelos → encargado:', datos.encargado);

    datos.idsVuelos.forEach(idVuelo => {
      asignacionesGuardadas[idVuelo] = datos.encargado;

      let vueloEncontrado = vuelos.find(v => {
        const claveA = 'A-' + (v.ID_OP_FLIGHT || '');
        const claveD = 'D-' + (v.ID_OP_FLIGHT || '');
        return claveA === idVuelo || claveD === idVuelo || String(v.idVuelo || '') === idVuelo;
      });

      if (vueloEncontrado) {
        vueloEncontrado.encargadoAsignado = datos.encargado;
        vueloEncontrado.encargado = datos.encargado;
        vueloEncontrado.IMP = datos.imp || '';
        Object.assign(vueloEncontrado, enriquecerVueloConRotacion(vueloEncontrado));
      } else {
        const vueloOrigen = arribosTAMS.find(v => 'A-' + v.ID_OP_FLIGHT === idVuelo) ||
                            salidasTAMS.find(v => 'D-' + v.ID_OP_FLIGHT === idVuelo);

        if (vueloOrigen) {
          const esArribo = idVuelo.startsWith('A-');
          const nuevoVuelo = enriquecerVueloConRotacion({
            idVuelo,
            nroVuelo: vueloOrigen.FLIGHT,
            vuelo: vueloOrigen.FLIGHT,
            matricula: vueloOrigen.ID_REG,
            posicion: vueloOrigen.STAND,
            tipo: esArribo ? 'ARRIBO' : 'SALIDA',
            esArribo,
            encargadoAsignado: datos.encargado,
            encargado: datos.encargado,
            IMP: datos.imp || '',
            STA: esArribo ? formatearHora(vueloOrigen.DT_STA || vueloOrigen.STA) : '',
            STD: !esArribo ? formatearHora(vueloOrigen.DT_STDA || vueloOrigen.STD) : '',
            fecha: new Date().toISOString().split('T')[0]
          });
          vuelos.push(nuevoVuelo);
        }
      }
    });

    emitirVuelosVectra();
    guardarVuelos();
    const lista = visibles();
    io.emit('listaVuelos', lista);
    io.emit('vuelosActualizados', { vuelos: lista, protegidas: posicionesProtegidas });
    io.emit('protegidasActualizadas', posicionesProtegidas);
  });

  socket.on('vuelos-nuevos-asignados', (datos) => {
    console.log('📤 Asignados:', datos.vuelos.length);

    datos.vuelos.forEach(v => {
      const posicion = normalizarPosicion(v.posicion);
      const matriculaNueva = String(v.matricula || '').trim();

      vuelos = vuelos.filter(existente => normalizarPosicion(existente.posicion) !== posicion);

      const liberada = liberarSiVueloNuevo(posicion, matriculaNueva);
      if (liberada) {
        io.emit('posicionLiberada', { posicion, nuevaMatricula: matriculaNueva });
      }

      const existeMismoVuelo = vuelos.find(e => {
        const nv = String(e.nroVuelo || e.vuelo || '').trim();
        const nd = String(v.nroVuelo || v.vuelo || '').trim();
        return nv === nd && e.fecha === v.fecha;
      });

      if (!existeMismoVuelo) {
        const enriquecido = enriquecerVueloConRotacion({ ...v, horaBajada: '', cerrado: false });
        vuelos.push(enriquecido);
      }
    });

    guardarVuelos();
    const lista = visibles();
    io.emit('listaVuelos', lista);
    io.emit('vuelosActualizados', { vuelos: lista, protegidas: posicionesProtegidas });
    io.emit('protegidasActualizadas', posicionesProtegidas);
  });

  socket.on('pedirTodosMisVuelos', (codigo) => {
    const cod = String(codigo).trim();
    const cod0 = cod.length === 1 ? '0' + cod : cod;
    const mis = visibles().filter(v => {
      const a1 = String(v.encargado || '').trim();
      const a2 = String(v.encargadoAsignado || '').trim();
      return a1 === cod || a1 === cod0 || a2 === cod || a2 === cod0;
    });
    socket.emit('vuelos-nuevos-asignados', { encargado: cod, vuelos: mis });
  });

  socket.on('cerrarVuelo', (datos) => {
    const nro = String(datos.nroVuelo || datos.vuelo).trim();
    const vuelo = vuelos.find(v => String(v.nroVuelo || v.vuelo).trim() === nro);
    if (vuelo) {
      Object.assign(vuelo, datos, { cerrado: true });
      guardarVuelos();

      const lista = visibles();
      io.emit('listaVuelos', lista);
      io.emit('vuelosActualizados', { vuelos: lista, protegidas: posicionesProtegidas });
    }
  });

  let ultimaOrdenLimpieza = 0;
  socket.on('limpiarDespuesInforme', () => {
    const ahora = Date.now();
    const tiempoDesdeUltima = ahora - ultimaOrdenLimpieza;

    if (tiempoDesdeUltima < 10000) return;
    ultimaOrdenLimpieza = ahora;

    vuelos = [];
    posicionesProtegidas = {};
    guardarProtegidas();
    guardarVuelos();

    const listaActualizada = visibles();
    io.emit('listaVuelos', listaActualizada);
    io.emit('vuelosActualizados', { vuelos: listaActualizada, protegidas: posicionesProtegidas });
    io.emit('protegidasActualizadas', posicionesProtegidas);
    io.emit('limpiezaTotalRealizada');
  });

  socket.on('mensaje-voz', (datos) => {
    io.emit('mensaje-voz', datos);
  });
});

actualizarTAMS();
setInterval(actualizarTAMS, 15000);

servidor.listen(PUERTO, () => {
  console.log('========================================');
  console.log('✅ ✅ SERVIDOR UNIDO INICIADO EN PUERTO ${PUERTO}`');
  console.log('✅ ANAROBER + VECTRA + TAMS + COREFIRE JUNTOS');
  console.log('✅ TAMS SE ACTUALIZA CADA 15 SEGUNDOS');
  console.log('✅ 📡 /arribos_json, /salidas_json y /catalogo_rotaciones.json');
  console.log('========================================');
});

