// =========================================================
// reportes-historial.js
// Consulta de los reportes de hallazgo (hub/reportes/historial.html). Antes
// era /reportes.html. Quien valida ve los de todos; los demás, los suyos.
//
// Lee solo la página visible (lista-paginada.js); los totales los da el
// servidor. Índices: estado, zona, proceso e inspectorUid + fechaHora (ver
// firestore.indexes.json). Si falta alguno, se lee el mes completo una vez.
// =========================================================

import { mostrarToast, escaparHtml, ICONOS } from "./utils.js";
import { crearLista, crearBuscador, crearNavegacion, sinTildes } from "./lista-paginada.js";
import { prepararPagina, puedeValidar, fotoReducida, contarReportes, avisosSinVer, crearVisor } from "./reportes-comun.js";

const $ = (id) => document.getElementById(id);
const filtroMes = $("filtro-mes");
const e = escaparHtml;

let usuario = null;
let valida = false; // ve y valida los reportes de todos
let elegido = null; // {campo, valor, texto} de la búsqueda
let avisos = [];
let respaldo = null; // mes completo, si falta un índice

const mesActual = () => { const h = new Date(); return `${h.getFullYear()}-${String(h.getMonth() + 1).padStart(2, "0")}`; };
const nombreMes = () => new Date(`${filtroMes.value || mesActual()}-15T12:00:00`).toLocaleDateString("es-GT", { month: "long", year: "numeric" });

protegerPagina(null, async (user, perfil, permisos) => {
  usuario = user;
  valida = puedeValidar(perfil, permisos);
  prepararPagina(perfil, permisos);
  filtroMes.value = mesActual();
  if (!valida) $("filtro-busqueda").placeholder = "Zona o proceso";
  navegacion.segunUrl();
  avisos = await avisosSinVer(user.uid);
  pintarAvisos();
});

/* ---------------------------------------------------------
   Consultas
   --------------------------------------------------------- */

function rango() {
  const [anio, mes] = (filtroMes.value || mesActual()).split("-").map(Number);
  return { desde: new Date(anio, mes - 1, 1), hasta: new Date(anio, mes, 0, 23, 59, 59, 999) };
}

/** Condiciones de igualdad, sin contar el estado (los botones de arriba). */
const igualdades = () => [
  ...(valida ? [] : [["inspectorUid", usuario.uid]]),
  ...(elegido ? [[elegido.campo, elegido.valor]] : []),
];

function consultaDelMes(iguales) {
  const { desde, hasta } = rango();
  let consulta = colReportes;
  iguales.forEach(([campo, valor]) => { consulta = consulta.where(campo, "==", valor); });
  return consulta.where("fechaHora", ">=", desde).where("fechaHora", "<=", hasta).orderBy("fechaHora", "desc");
}

const conId = (d) => ({ id: d.id, ...d.data() });

async function traer(cantidad, cursor) {
  const iguales = [...igualdades(), ...(lista.segmento ? [["estado", lista.segmento]] : [])];
  try {
    let consulta = consultaDelMes(iguales);
    if (cursor) consulta = consulta.startAfter(cursor);
    const snap = await consulta.limit(cantidad).get();
    return { registros: snap.docs.map(conId), cursor: snap.docs[snap.docs.length - 1] || cursor, hayMas: snap.docs.length === cantidad };
  } catch (error) {
    if (error?.code !== "failed-precondition" || cursor) throw error;
    console.warn("Falta un índice de Firestore; se lee el mes completo. El enlace para crearlo:", error.message);
    const todos = await mesCompleto();
    return { registros: todos.filter((r) => iguales.every(([campo, valor]) => r[campo] === valor)), cursor: null, hayMas: false };
  }
}

async function mesCompleto() {
  const clave = filtroMes.value;
  if (respaldo?.clave !== clave) {
    let registros;
    if (valida) registros = (await consultaDelMes([]).get()).docs.map(conId);
    else {
      // Sin ningún índice: todos los propios, y el mes se separa aquí.
      const { desde, hasta } = rango();
      const cuando = (r) => r.fechaHora?.toMillis?.() || 0;
      registros = (await colReportes.where("inspectorUid", "==", usuario.uid).get()).docs.map(conId)
        .filter((r) => cuando(r) >= desde.getTime() && cuando(r) <= hasta.getTime())
        .sort((a, b) => cuando(b) - cuando(a));
    }
    respaldo = { clave, registros };
  }
  return respaldo.registros;
}

async function contar() {
  const { desde, hasta } = rango();
  const base = [
    ...igualdades().map(([campo, valor]) => [campo, "EQUAL", valor]),
    ["fechaHora", "GREATER_THAN_OR_EQUAL", desde], ["fechaHora", "LESS_THAN_OR_EQUAL", hasta],
  ];
  const [total, pendiente, validado] = (await Promise.allSettled([
    contarReportes(base),
    contarReportes([["estado", "EQUAL", "pendiente"], ...base]),
    contarReportes([["estado", "EQUAL", "validado"], ...base]),
  ])).map((r) => r.value ?? null);
  return { total, segmentos: { pendiente, validado } };
}

/* ---------------------------------------------------------
   Lista
   --------------------------------------------------------- */

const SEGUIMIENTO = { abierto: "Abierto", en_proceso: "En proceso", corregido: "Corregido" };
const TONO = { "Crítico": "hist__sello--no", Mayor: "hist__sello--alerta", Menor: "hist__sello--alerta" };

function sello(r) {
  if (r.estado !== "validado") return '<span class="hist__sello hist__sello--pendiente">Pendiente</span>';
  return `<span class="hist__sello ${TONO[r.gravedad] || ""}">${TONO[r.gravedad] ? "" : ICONOS.check}${e(r.gravedad || "Validado")}</span>`;
}

function fechaCorta(marca) {
  const f = marca?.toDate?.();
  if (!f) return "—";
  const dia = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"][f.getDay()];
  return `${dia} ${String(f.getDate()).padStart(2, "0")}/${String(f.getMonth() + 1).padStart(2, "0")}`;
}

const miniatura = (r) => (r.fotos?.[0]
  ? `<img class="rdet__mini" src="${e(fotoReducida(r.fotos[0], 112, ",h_112,c_fill"))}" data-original="${e(r.fotos[0])}" alt="" loading="lazy" />`
  : '<span class="rdet__mini"></span>');

const lista = crearLista({
  raiz: document.querySelector(".hist"),
  traer,
  contar,
  hayFiltros: () => Boolean(elegido) || filtroMes.value !== mesActual(),
  titulo: (total) => `${total === null ? "Reportes" : `${total} ${total === 1 ? "reporte" : "reportes"}`} en ${e(nombreMes())}`,
  vacio: () => (elegido || lista.segmento ? "No hay reportes con estos filtros." : "No hay reportes en este mes."),
  filaTabla: (r) => `
    <td>${fechaCorta(r.fechaHora)}</td>
    <td>${miniatura(r)}</td>
    <td><strong>${e(r.zona || "—")}</strong></td>
    <td title="${e(r.descripcion || "")}">${e(r.descripcion || "—")}</td>
    <td>${e(r.inspectorNombre || "—")}</td>
    <td>${sello(r)}</td>
    <td><button type="button" class="hist__ver" data-accion="ver" aria-label="Ver reporte de ${e(r.zona || "sin zona")}">›</button></td>`,
  filaMovil: (r) => `
    ${miniatura(r)}
    <span class="hist__fila-texto">
      <span class="hist__fila-titulo"><strong>${e(r.zona || "—")}</strong></span>
      <span class="hist__fila-cliente">${e(r.descripcion || "—")}</span>
      <span class="hist__fila-meta">${fechaCorta(r.fechaHora)}${valida ? ` · ${e(r.inspectorNombre || "—")}` : ""}</span>
    </span>${sello(r)}`,
  abrir: (r) => navegacion.abrir(r.id),
});

/* ---------- Búsqueda: zona, proceso o inspector ---------- */

let zonas = [], procesos = [];
const inspectores = new Map(); // uid -> nombre

/** Zonas activas; aprovecha la copia de 24 h que ya guarda el formulario. */
async function leerZonas() {
  try {
    const guardado = JSON.parse(localStorage.getItem(`catalogo_${colZonas.path}`) || "null");
    if (guardado && Date.now() - guardado.t < 24 * 60 * 60 * 1000) return guardado.opciones.map((z) => z.nombre);
  } catch { /* copia ilegible: se lee de nuevo */ }
  return nombresDe(await colZonas.get());
}
const nombresDe = (snap) => snap.docs.map((d) => d.data()).filter((d) => d.activo !== false && d.nombre).map((d) => d.nombre);

const buscador = crearBuscador({
  campo: $("filtro-busqueda"),
  lista: $("sugerencias"),
  // Los catálogos se leen la primera vez que se busca, no al abrir.
  preparar: () => Promise.all([
    leerZonas().then((n) => { zonas = n; }),
    colProcesos.get().then((s) => { procesos = nombresDe(s); }),
    // La lista de usuarios solo la puede leer un gestor; si no, bastan los nombres ya vistos.
    valida ? colUsuarios.get().then((s) => s.docs.forEach((d) => inspectores.set(d.id, d.data().nombre || d.data().correo || d.id))).catch(() => {}) : null,
  ]),
  opciones(texto) {
    const clave = sinTildes(texto);
    if (valida) lista.registros.forEach((r) => { if (r.inspectorUid && r.inspectorNombre) inspectores.set(r.inspectorUid, r.inspectorNombre); });
    const de = (nombres, etiqueta, campo) => nombres.filter((n) => sinTildes(n).includes(clave)).slice(0, 4)
      .map((n) => ({ etiqueta, texto: n, campo, valor: n }));
    return [
      ...de(zonas, "Zona", "zona"),
      ...de(procesos, "Proceso", "proceso"),
      ...[...inspectores].filter(([, n]) => sinTildes(n).includes(clave)).slice(0, 4)
        .map(([uid, n]) => ({ etiqueta: "Inspector", texto: n, campo: "inspectorUid", valor: uid })),
    ];
  },
  alElegir(opcion) {
    elegido = opcion;
    lista.consultar();
  },
});

filtroMes.addEventListener("change", () => lista.consultarPronto());
$("btn-limpiar-filtros").addEventListener("click", () => {
  filtroMes.value = mesActual();
  elegido = null;
  buscador.limpiar();
  lista.segmento = "";
  lista.consultar();
});

/* ---------- Respuestas del coordinador que el autor no ha visto ---------- */

function pintarAvisos() {
  $("avisos").classList.toggle("oculto", !avisos.length);
  $("avisos").innerHTML = avisos.map((r) => `
    <a class="nrep__aviso nrep__aviso--info" href="historial.html?ver=${encodeURIComponent(r.id)}" data-aviso="${e(r.id)}">
      ${e(r.ultimoCambioAdmin?.nombre || "El coordinador")} respondió a tu reporte de <strong>${e(r.zona || "—")}</strong>. Ver&nbsp;→
    </a>`).join("");
}
$("avisos").addEventListener("click", (evento) => {
  const id = evento.target.closest("[data-aviso]")?.dataset.aviso;
  if (!id) return;
  evento.preventDefault();
  navegacion.abrir(id);
});

/* ---------------------------------------------------------
   Detalle
   --------------------------------------------------------- */

const verFoto = crearVisor();
let abierto = null;

const navegacion = crearNavegacion({
  pagina: "historial.html",
  mostrarDetalle,
  mostrarLista() {
    $("vista-detalle").classList.add("oculto");
    $("vista-lista").classList.remove("oculto");
    return lista.mostrar();
  },
});
$("btn-volver").addEventListener("click", () => navegacion.volver());

async function mostrarDetalle(id) {
  $("vista-lista").classList.add("oculto");
  $("vista-detalle").classList.remove("oculto");
  $("enlace-validar").classList.add("oculto");
  $("detalle").innerHTML = '<p class="rep__vacio">Cargando…</p>';
  let reporte = lista.buscar(id) || avisos.find((r) => r.id === id);
  if (!reporte) {
    try {
      const doc = await colReportes.doc(id).get();
      reporte = doc.exists ? conId(doc) : null;
    } catch (error) {
      console.warn("No se pudo leer el reporte:", error); // de otra persona, o sin conexión
    }
    if (navegacion.idEnUrl() !== id) return;
  }
  if (!reporte) {
    $("detalle").innerHTML = '<p class="rep__vacio">No se pudo abrir este reporte: ya no existe o no tienes permiso para verlo.</p>';
    return;
  }
  abierto = reporte;
  pintarDetalle(reporte);
  // Solo el autor lo da por visto: si lo abre otra persona, el aviso debe seguirle llegando.
  if (reporte.cambioSinVer && reporte.inspectorUid === usuario.uid) {
    reporte.cambioSinVer = false;
    avisos = avisos.filter((r) => r.id !== id);
    pintarAvisos();
    colReportes.doc(id).update({ cambioSinVer: false }).catch((error) => console.warn("No se pudo marcar como visto:", error));
  }
}

function pintarDetalle(r) {
  const fotos = r.fotos || [];
  const cambio = r.ultimoCambioAdmin;
  const corregidos = (cambio?.campos || []).filter((c) => c.cambio);
  const seguimiento = r.estadoHallazgo || "abierto";
  const dato = (nombre, valor) => `<div><dt>${nombre}</dt><dd>${e(valor || "—")}</dd></div>`;

  $("detalle").innerHTML = `
    <header class="rdet__cabeza">
      <div><h1>${e(r.zona || "Sin zona")}</h1><p>${e(r.proceso || "Sin proceso")} · ${e(formatearFechaHora(r.fechaHora))}</p></div>
      ${sello(r)}
    </header>
    <div class="rdet__cuerpo">
      <div class="rdet__fotos">${fotos.map((f, i) => `
        <button type="button" data-foto="${i}" aria-label="Ampliar foto ${i + 1}"><img src="${e(fotoReducida(f, 700))}" data-original="${e(f)}" alt="" /></button>`).join("") || '<p class="rep__vacio">Sin fotos.</p>'}
      </div>
      <div class="rdet__datos">
        <p class="rdet__descripcion">${e(r.descripcion || "Sin descripción")}</p>
        <dl>${dato("Categoría", textoCategoria(r))}${dato("Turno", r.turno)}${dato("Inspector", r.inspectorNombre)}${
          dato("Validación", r.estado === "validado" ? `Por ${r.validadoPorNombre || "—"}, ${formatearFechaHora(r.fechaValidacion)}` : "Pendiente")}</dl>
        ${corregidos.length || cambio?.mensaje || cambio?.ubicacionCorregida ? `
          <section class="rdet__respuesta">
            <h2>Respuesta del coordinador</h2>
            ${cambio.mensaje ? `<p>${e(cambio.mensaje)}</p>` : ""}
            ${corregidos.map((c) => `<p><strong>${e(c.etiqueta)}:</strong> <s>${e(c.antes)}</s> → ${e(c.despues)}</p>`).join("")}
            ${cambio.ubicacionCorregida ? "<p>También corrigió el punto en el plano.</p>" : ""}
          </section>` : ""}
        <label class="rep__campo">¿Ya se corrigió en planta?
          <select id="seguimiento">${Object.entries(SEGUIMIENTO).map(([v, t]) => `<option value="${v}" ${v === seguimiento ? "selected" : ""}>${t}</option>`).join("")}</select>
        </label>
      </div>
      <div class="rdet__plano"><div class="contenedor-plano" id="plano"></div></div>
    </div>`;

  const validar = $("enlace-validar");
  validar.classList.toggle("oculto", !valida);
  validar.href = `index.html?ver=${encodeURIComponent(r.id)}`;
  validar.textContent = r.estado === "validado" ? "Editar" : "Validar";
  mostrarPlano(r).catch((error) => console.warn("No se pudo mostrar el plano:", error));
}

let plano = null; // se carga una vez y se mueve de un reporte a otro
async function mostrarPlano(r) {
  const caja = document.createElement("div");
  caja.className = "contenedor-plano";
  $("plano").replaceWith(plano ? plano.caja : caja);
  if (!plano) {
    plano = { caja };
    plano.listo = Promise.all([cargarPlanoImagenReal(caja), obtenerEsquinasPlanoGPS()]);
    plano.listo.catch(() => { plano = null; });
  }
  const [marco, esquinas] = await plano.listo;
  if (abierto !== r) return;
  // Los reportes antiguos no traen un punto usable: se calcula desde el GPS.
  let punto = r.planoPunto && r.planoPunto.x <= 100 && r.planoPunto.y <= 100 ? r.planoPunto : null;
  if (!punto && r.gps && esquinas) punto = gpsAPuntoPlano(r.gps, esquinas);
  plano.caja.parentElement.classList.toggle("oculto", !punto);
  if (!punto) return;
  marcarPinEnPlano(marco, punto);
  enfocarPuntoPlano(marco, punto);
}

$("detalle").addEventListener("click", (evento) => {
  const foto = evento.target.closest("[data-foto]");
  if (foto) verFoto(abierto.fotos, Number(foto.dataset.foto));
});

$("detalle").addEventListener("change", async (evento) => {
  if (evento.target.id !== "seguimiento") return;
  const select = evento.target, reporte = abierto, antes = reporte.estadoHallazgo || "abierto";
  select.disabled = true;
  try {
    await colReportes.doc(reporte.id).update({ estadoHallazgo: select.value });
    reporte.estadoHallazgo = select.value;
    mostrarToast(`Guardado: ${SEGUIMIENTO[select.value]}.`, "exito");
  } catch (error) {
    console.error("No se pudo guardar el seguimiento:", error);
    select.value = antes;
    mostrarToast("No se pudo guardar. Revisa tu conexión e intenta de nuevo.", "error");
  } finally {
    select.disabled = false;
  }
});
