// =========================================================
// hub/js/reportes.js
// Validación de los hallazgos que levantan los inspectores
// (hub/reportes/index.html). Antes vivía en /admin/validacion.html.
//
// Comparte con la app de Reportes, como scripts globales, el modelo de datos,
// el plano y el buscador de zonas: /js/config.js, /js/firebase-init.js,
// /js/auth.js y /js/reportes.js. De ahí salen colReportes, protegerPagina, etc.
//
// Lecturas: 10 reportes por página y 2 conteos al abrir. Los catálogos y el
// plano se leen una sola vez, al abrir el primer reporte.
// =========================================================

import { escaparHtml, iniciales, mostrarToast } from "./utils.js";

const $ = (id) => document.getElementById(id);
const POR_PAGINA = 10;
const contenedor = document.querySelector(".rep");
const lista = $("lista"), formulario = $("detalle"), visor = $("visor");

let usuario = null, perfil = null;
const estado = {
  bandeja: "pendiente",
  registros: [], cursor: null, hayMas: false, cargando: false,
  conteos: { pendiente: null, validado: null },
  actual: null, // reporte abierto
  fotos: [], foto: 0,
  punto: null, gps: null, // ubicación en edición
  editado: false,
  eligiendo: false, seleccion: new Set(),
};
let version = 0; // descarta respuestas de una bandeja que ya no está abierta

/** Un aviso a la vez: al validar varios seguidos, apilados taparían el formulario. */
function avisar(mensaje, tipo) {
  document.querySelectorAll(".toast").forEach((toast) => toast.remove());
  mostrarToast(mensaje, tipo);
}

const esEscritorio = () => window.matchMedia("(min-width: 1000px)").matches;
const idEnUrl = () => new URLSearchParams(location.search).get("ver");
const urlDe = (id) => (id ? `index.html?ver=${encodeURIComponent(id)}` : "index.html");
const nombrePropio = () => perfil.nombre || perfil.correo;

/* ---------------------------------------------------------
   Arranque
   --------------------------------------------------------- */

protegerPagina(null, async (user, datos, permisos) => {
  usuario = user;
  perfil = datos;
  $("texto-usuario").textContent = nombrePropio();
  $("avatar-usuario").textContent = iniciales(nombrePropio());
  aplicarVisibilidadNav(perfil, permisos);
  if (perfil.rol !== "admin" && permisos?.validacion !== true) {
    contenedor.innerHTML = '<p class="rep__vacio">Tu cuenta no tiene permiso para validar reportes. Pídelo a un administrador.</p>';
    return;
  }
  // Borrar es exclusivo del admin: corregir no es lo mismo que borrar.
  $("btn-eliminar").classList.toggle("oculto", perfil.rol !== "admin");
  contar();

  const id = idEnUrl();
  const enlazado = id ? await leerReporte(id) : null;
  if (enlazado) estado.bandeja = enlazado.estado;
  await cargarBandeja();
  if (enlazado) abrir(enlazado);
  else abrirPrimero();
});

$("btn-salir").addEventListener("click", () => cerrarSesionYSalir());

async function leerReporte(id) {
  try {
    const doc = await colReportes.doc(id).get();
    if (doc.exists) return { id, ...doc.data() };
    avisar("Ese reporte ya no existe.", "error");
  } catch (error) {
    console.error("No se pudo leer el reporte:", error);
  }
  return null;
}

/* ---------------------------------------------------------
   Bandeja
   --------------------------------------------------------- */

/** Cuenta en el servidor (1 lectura por conteo). El SDK compat no trae count(). */
async function contar() {
  const uno = async (valor) => {
    const respuesta = await fetch(
      `https://firestore.googleapis.com/v1/projects/${FIREBASE_CONFIG.projectId}/databases/(default)/documents:runAggregationQuery`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await auth.currentUser.getIdToken()}` },
        body: JSON.stringify({ structuredAggregationQuery: {
          structuredQuery: {
            from: [{ collectionId: "reportes" }],
            where: { fieldFilter: { field: { fieldPath: "estado" }, op: "EQUAL", value: { stringValue: valor } } },
          },
          aggregations: [{ alias: "n", count: {} }],
        } }),
      }
    );
    if (!respuesta.ok) throw new Error(`Conteo: ${respuesta.status}`);
    window.MedidorLecturas?.contar("reportes (conteo)", 1);
    return Number((await respuesta.json())[0].result.aggregateFields.n.integerValue);
  };
  try {
    const [pendiente, validado] = await Promise.all([uno("pendiente"), uno("validado")]);
    estado.conteos = { pendiente, validado };
  } catch (error) {
    console.warn("No se pudieron contar los reportes:", error);
    estado.conteos = { pendiente: null, validado: null };
  }
  pintarPestanas();
}

function pintarPestanas() {
  document.querySelectorAll("[data-bandeja]").forEach((boton) => {
    boton.setAttribute("aria-pressed", String(boton.dataset.bandeja === estado.bandeja));
    boton.querySelector("b").textContent = estado.conteos[boton.dataset.bandeja] ?? "";
  });
  $("btn-seleccionar").classList.toggle("oculto", estado.bandeja !== "pendiente");
}

async function cargarBandeja() {
  version++;
  Object.assign(estado, { registros: [], cursor: null, hayMas: true, cargando: false });
  elegirVarios(false);
  pintarPestanas();
  lista.innerHTML = '<p class="rep__vacio">Cargando…</p>';
  await cargarMas();
}

async function cargarMas() {
  if (estado.cargando || !estado.hayMas) return;
  estado.cargando = true;
  const mia = version;
  try {
    let consulta = colReportes.where("estado", "==", estado.bandeja).orderBy("creadoEn", "desc").limit(POR_PAGINA);
    if (estado.cursor) consulta = consulta.startAfter(estado.cursor);
    const snap = await consulta.get();
    if (mia !== version) return;
    estado.registros.push(...snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    estado.cursor = snap.docs[snap.docs.length - 1] || estado.cursor;
    estado.hayMas = snap.docs.length === POR_PAGINA;
    estado.cargando = false;
    pintarLista();
  } catch (error) {
    if (mia !== version) return;
    estado.cargando = false;
    console.error("Error al cargar los reportes:", error);
    if (estado.registros.length) avisar("No se pudieron cargar más reportes.", "error");
    else lista.innerHTML = '<p class="rep__vacio">No se pudieron cargar los reportes. Revisa tu conexión y toca Actualizar.</p>';
    throw error;
  }
}

/** Pide a Cloudinary la foto ya reducida: la original pesa mucho para una miniatura. */
const fotoReducida = (url, ancho, recorte = "") =>
  String(url || "").replace(/(res\.cloudinary\.com\/[^/]+\/image\/upload\/)/, `$1w_${ancho}${recorte},q_auto,f_auto/`);

const pildora = (g) => (g ? `<span class="rep__pildora rep__pildora--${claseGravedad(g)}">${escaparHtml(g)}</span>` : "");

function pintarLista() {
  if (!estado.registros.length) {
    lista.innerHTML = `<p class="rep__vacio">${estado.bandeja === "pendiente" ? "No queda nada por validar. ¡Todo al día!" : "Todavía no hay reportes validados."}</p>`;
    return;
  }
  lista.innerHTML = estado.registros.map((r) => {
    const marcado = estado.seleccion.has(r.id);
    const control = estado.eligiendo ? `<input type="checkbox" tabindex="-1" aria-hidden="true" ${marcado ? "checked" : ""} />` : "";
    const seleccion = estado.eligiendo ? `aria-pressed="${marcado}"` : estado.actual?.id === r.id ? 'aria-current="true"' : "";
    return `
      <button type="button" class="rep__fila" data-id="${escaparHtml(r.id)}" ${seleccion}>
        ${control}
        ${r.fotos?.[0] ? `<img src="${escaparHtml(fotoReducida(r.fotos[0], 112, ",h_112,c_fill"))}" data-original="${escaparHtml(r.fotos[0])}" alt="" loading="lazy" />` : '<span class="rep__sin-foto"></span>'}
        <span class="rep__fila-texto">
          <strong>${escaparHtml(r.zona || "Sin zona")}</strong>
          <span>${escaparHtml(r.descripcion || "Sin descripción")}</span>
          <small>${escaparHtml(r.inspectorNombre || "—")} · ${escaparHtml(formatearFechaHora(r.fechaHora))}</small>
        </span>
        ${pildora(r.gravedad)}
      </button>`;
  }).join("") + (estado.hayMas ? '<button type="button" class="btn btn-secundario btn-sm rep__mas" data-mas>Cargar más</button>' : "");
}

// Si Cloudinary no entrega la versión reducida, se usa la original.
document.addEventListener("error", (evento) => {
  const { target } = evento;
  if (target.dataset?.original && target.src !== target.dataset.original) target.src = target.dataset.original;
}, true);

lista.addEventListener("click", async (evento) => {
  if (evento.target.closest("[data-mas]")) {
    evento.target.disabled = true;
    evento.target.textContent = "Cargando…";
    await cargarMas().catch(pintarLista);
    return;
  }
  const id = evento.target.closest("[data-id]")?.dataset.id;
  if (!id) return;
  if (estado.eligiendo) {
    if (!estado.seleccion.delete(id)) estado.seleccion.add(id);
    pintarLista();
    pintarLote();
    return;
  }
  if (id !== estado.actual?.id && !puedeSalir()) return;
  abrir(estado.registros.find((r) => r.id === id), { nuevo: true });
});

document.querySelectorAll("[data-bandeja]").forEach((boton) => boton.addEventListener("click", async () => {
  if (boton.dataset.bandeja === estado.bandeja || !puedeSalir()) return;
  estado.bandeja = boton.dataset.bandeja;
  await recargar();
}));

$("btn-actualizar").addEventListener("click", () => {
  if (!puedeSalir()) return;
  contar();
  recargar();
});

async function recargar() {
  cerrarDetalle();
  await cargarBandeja().catch(() => {});
  abrirPrimero();
}

/* ---------------------------------------------------------
   Aprobar varios con la misma gravedad
   --------------------------------------------------------- */

const opcionesDe = (valores, primera) =>
  `<option value="">${primera}</option>` + valores.map((v) => `<option>${escaparHtml(v)}</option>`).join("");
$("lote-gravedad").innerHTML = opcionesDe(NIVELES_GRAVEDAD, "Gravedad para todos…");

function elegirVarios(si) {
  estado.eligiendo = si;
  estado.seleccion.clear();
  $("lote-gravedad").value = "";
  $("barra-lote").classList.toggle("oculto", !si);
  $("barra-bandeja").classList.toggle("oculto", si);
  pintarLote();
}

function pintarLote() {
  const n = estado.seleccion.size;
  $("btn-aprobar-lote").disabled = !n || !$("lote-gravedad").value;
  $("btn-aprobar-lote").textContent = n ? `Aprobar ${n}` : "Aprobar";
}

$("btn-seleccionar").addEventListener("click", () => { elegirVarios(true); pintarLista(); });
$("btn-cancelar-lote").addEventListener("click", () => { elegirVarios(false); pintarLista(); });
$("lote-gravedad").addEventListener("change", pintarLote);

$("btn-todos").addEventListener("click", async () => {
  const boton = $("btn-todos"), mia = version;
  boton.disabled = true;
  try {
    while (estado.hayMas && mia === version) {
      boton.textContent = `Cargando… ${estado.registros.length}`;
      if (estado.cargando) await new Promise((r) => setTimeout(r, 150)); // ya hay una página en camino
      else await cargarMas();
    }
    if (mia === version && estado.eligiendo) estado.registros.forEach((r) => estado.seleccion.add(r.id));
  } catch { /* cargarMas ya avisó */ } finally {
    boton.disabled = false;
    boton.textContent = "Todos los pendientes";
    pintarLista();
    pintarLote();
  }
});

/** Campos que deja cualquier validación, individual o por lote. */
const datosValidacion = (gravedad, extra = {}) => ({
  gravedad,
  estado: "validado",
  validadoPor: usuario.uid,
  validadoPorNombre: nombrePropio(),
  validadoPorPuesto: perfil.puesto || null,
  fechaValidacion: firebase.firestore.FieldValue.serverTimestamp(),
  historialValidacion: firebase.firestore.FieldValue.arrayUnion({
    uid: usuario.uid, nombre: nombrePropio(), puesto: perfil.puesto || null,
    fecha: new Date().toISOString(), gravedad, ...extra,
  }),
});

$("btn-aprobar-lote").addEventListener("click", async () => {
  const ids = [...estado.seleccion], gravedad = $("lote-gravedad").value;
  if (!confirm(`¿Aprobar ${ids.length} reporte${ids.length === 1 ? "" : "s"} con gravedad "${gravedad}"? No se cambia ningún otro dato ni se avisa a los inspectores.`)) return;
  const boton = $("btn-aprobar-lote");
  boton.disabled = true;
  boton.textContent = "Aprobando…";
  const hechos = [];
  try {
    // Un lote de Firestore admite hasta 500 escrituras; se usan 400 por margen.
    for (let i = 0; i < ids.length; i += 400) {
      const trozo = ids.slice(i, i + 400);
      const lote = db.batch();
      trozo.forEach((id) => lote.update(colReportes.doc(id), datosValidacion(gravedad, { porLote: true })));
      await lote.commit();
      hechos.push(...trozo);
    }
    avisar(`${hechos.length} reporte${hechos.length === 1 ? " aprobado" : "s aprobados"}.`, "exito");
  } catch (error) {
    console.error("Error al aprobar por lote:", error);
    avisar(`Se aprobaron ${hechos.length} de ${ids.length}. Revisa tu conexión e intenta con el resto.`, "error");
  }
  if (!hechos.length) return pintarLote();
  const abiertoHecho = hechos.includes(estado.actual?.id);
  if (abiertoHecho) cerrarDetalle();
  elegirVarios(false);
  await sacarDeBandeja(hechos, true);
  if (!estado.actual) abrirPrimero();
});

/** Quita reportes de la bandeja abierta y la rellena si se está vaciando. */
async function sacarDeBandeja(ids, validados) {
  estado.registros = estado.registros.filter((r) => !ids.includes(r.id));
  const { conteos } = estado;
  if (conteos[estado.bandeja] !== null) conteos[estado.bandeja] -= ids.length;
  if (validados && conteos.validado !== null) conteos.validado += ids.length;
  pintarPestanas();
  pintarLista();
  if (estado.registros.length < 4) await cargarMas().catch(() => {});
}

/* ---------------------------------------------------------
   Reporte abierto
   --------------------------------------------------------- */

function puedeSalir() {
  return !estado.editado || confirm("Hay cambios sin guardar en este reporte. ¿Salir sin guardarlos?");
}

function abrirPrimero() {
  if (esEscritorio() && estado.registros.length) abrir(estado.registros[0]);
}

function cerrarDetalle() {
  estado.actual = null;
  estado.editado = false;
  formulario.classList.add("oculto");
  $("detalle-vacio").classList.remove("oculto");
  contenedor.classList.remove("rep--detalle");
  if (idEnUrl()) history.replaceState(null, "", urlDe(null));
  pintarLista();
}

let catalogos = null; // se leen una vez, al abrir el primer reporte
function leerCatalogos() {
  const nombres = async (coleccion) => (await coleccion.get()).docs
    .map((d) => d.data()).filter((d) => d.activo !== false && d.nombre).map((d) => d.nombre)
    .sort((a, b) => a.localeCompare(b, "es"));
  catalogos = catalogos || Promise.all([nombres(colProcesos), nombres(colCategorias)]);
  catalogos.catch(() => { catalogos = null; });
  return catalogos;
}

/** Llena un select y deja elegido el valor del reporte, aunque ya no esté en el catálogo. */
function llenarSelect(select, valores, actual) {
  select.innerHTML = opcionesDe(valores, "Sin especificar");
  if (!actual) return;
  const igual = valores.find((v) => normalizarClave(v) === normalizarClave(actual));
  if (!igual) select.add(new Option(`${actual} (histórico)`, actual));
  select.value = igual || actual;
}

let plano = null; // un solo plano para todos los reportes: solo se mueve el pin
function prepararPlano() {
  plano = plano || Promise.all([cargarPlanoImagenReal($("d-plano")), obtenerEsquinasPlanoGPS()]).then(([marco, esquinas]) => {
    habilitarSeleccionPuntoPlanoReal(marco, (punto) => {
      estado.punto = punto;
      if (esquinas) estado.gps = puntoPlanoAGPS(punto, esquinas);
      estado.editado = true;
    });
    return { marco, esquinas };
  });
  return plano;
}

async function ubicarEnPlano(reporte) {
  const { marco, esquinas } = await prepararPlano();
  if (estado.actual !== reporte) return;
  if (!estado.punto && esquinas && reporte.gps) estado.punto = gpsAPuntoPlano(reporte.gps, esquinas);
  marco.querySelector(".plano-real-capa-puntos").innerHTML = "";
  if (estado.punto) {
    marcarPinEnPlano(marco, estado.punto);
    enfocarPuntoPlano(marco, estado.punto);
  } else {
    marco._zoomPlano.escala = 1;
    marco._zoomPlano.aplicar();
  }
}

$("d-gravedad").innerHTML = NIVELES_GRAVEDAD.map((g) =>
  `<label><input type="radio" name="gravedad" value="${g}" /><span class="rep__pildora--${claseGravedad(g)}">${g}</span></label>`).join("");
const gravedadElegida = () => formulario.elements.gravedad.value;

/** @param {{nuevo?: boolean}} [o] nuevo: en el celular suma un paso al historial, para que Atrás vuelva a la lista */
async function abrir(reporte, { nuevo = false } = {}) {
  const mismo = reporte.id === idEnUrl();
  if (!mismo) history[nuevo && !esEscritorio() ? "pushState" : "replaceState"](null, "", urlDe(reporte.id));
  estado.actual = reporte;
  estado.editado = false;
  estado.fotos = reporte.fotos || [];
  // Los reportes antiguos guardaban el punto en 0-1000 de otro plano: se recalcula desde el GPS.
  estado.punto = reporte.planoPunto && reporte.planoPunto.x <= 100 && reporte.planoPunto.y <= 100 ? reporte.planoPunto : null;
  estado.gps = reporte.gps || null;

  $("detalle-vacio").classList.add("oculto");
  formulario.classList.remove("oculto");
  contenedor.classList.add("rep--detalle");
  $("d-cuerpo").scrollTop = 0;
  if (!esEscritorio()) window.scrollTo(0, 0);
  pintarLista();
  lista.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });

  const pendiente = reporte.estado === "pendiente";
  $("d-titulo").textContent = `${reporte.zona || "Sin zona"} · ${reporte.proceso || "Sin proceso"}`;
  $("d-datos").textContent = `${reporte.inspectorNombre || "—"} · ${formatearFechaHora(reporte.fechaHora)}`;
  $("d-validado").classList.toggle("oculto", pendiente);
  $("d-validado").textContent = pendiente ? "" : `Validado por ${reporte.validadoPorNombre || "—"} el ${formatearFechaHora(reporte.fechaValidacion)}`;
  formulario.querySelectorAll('[name="gravedad"]').forEach((r) => { r.checked = r.value === reporte.gravedad; });
  $("d-descripcion").value = reporte.descripcion || "";
  $("d-zona").value = reporte.zona || "";
  llenarSelect($("d-turno"), NIVELES_TURNO_REPORTE, reporte.turno);
  llenarSelect($("d-proceso"), [], reporte.proceso);
  llenarSelect($("d-categoria"), [], reporte.categoria);
  $("d-seguimiento").value = reporte.estadoHallazgo || "abierto";
  $("d-mensaje").value = "";
  $("btn-guardar").disabled = false;
  $("btn-guardar").textContent = pendiente ? "Validar y seguir" : "Guardar cambios";
  pintarFoto(0);

  prepararZonas();
  ubicarEnPlano(reporte).catch((error) => console.warn("No se pudo mostrar el plano:", error));
  try {
    const [procesos, categorias] = await leerCatalogos();
    if (estado.actual !== reporte) return;
    // Si ya eligió algo mientras cargaba, se respeta.
    llenarSelect($("d-proceso"), procesos, $("d-proceso").value);
    llenarSelect($("d-categoria"), categorias, $("d-categoria").value);
  } catch (error) {
    console.error("No se pudieron leer los catálogos:", error);
    avisar("No se cargaron los procesos y categorías. Vuelve a abrir el reporte.", "error");
  }
}

let zonasListas = false;
function prepararZonas() {
  if (zonasListas) return;
  zonasListas = true;
  crearAutocompletarConCreacion({
    inputEl: $("d-zona"), listaEl: $("d-zonas"), coleccion: colZonas, uidUsuario: usuario.uid,
    onSeleccion: () => { estado.editado = true; },
  });
}

formulario.addEventListener("input", () => { estado.editado = true; });

$("btn-volver").addEventListener("click", () => { if (puedeSalir()) cerrarDetalle(); });

window.addEventListener("popstate", async () => {
  if (estado.editado && !puedeSalir()) {
    history.pushState(null, "", urlDe(estado.actual.id));
    return;
  }
  const id = idEnUrl();
  if (!id) return cerrarDetalle();
  const reporte = estado.registros.find((r) => r.id === id) || await leerReporte(id);
  if (reporte) abrir(reporte);
  else cerrarDetalle();
});

/* ---------- Guardar ---------- */

formulario.addEventListener("submit", async (evento) => {
  evento.preventDefault();
  const reporte = estado.actual;
  const gravedad = gravedadElegida();
  if (!gravedad) {
    avisar("Elige la gravedad del hallazgo.", "error");
    $("d-gravedad").querySelector("input").focus();
    return;
  }
  if (!navigator.onLine) return avisar("No hay conexión. Intenta de nuevo cuando vuelva.", "error");

  const nuevos = {
    turno: $("d-turno").value || null,
    zona: $("d-zona").value.trim(),
    proceso: $("d-proceso").value.trim(),
    categoria: $("d-categoria").value.trim() || null,
    descripcion: $("d-descripcion").value.trim(),
    gps: estado.gps,
    gravedad,
  };
  if (!nuevos.zona) return avisar("Escribe la zona del hallazgo.", "error");
  const mensaje = $("d-mensaje").value.trim();
  const seguimiento = $("d-seguimiento").value;

  const cambios = { ...nuevos, ...datosValidacion(gravedad), planoPunto: estado.punto };
  if (seguimiento !== (reporte.estadoHallazgo || "abierto")) cambios.estadoHallazgo = seguimiento;
  // Al inspector solo se le avisa si algo cambió o si hay un mensaje para él.
  const comparacion = construirComparacionCambios(reporte, nuevos);
  if (comparacion.hayDiferencias || mensaje) {
    cambios.cambioSinVer = true;
    cambios.ultimoCambioAdmin = {
      uid: usuario.uid,
      nombre: nombrePropio(),
      fecha: firebase.firestore.FieldValue.serverTimestamp(),
      mensaje: mensaje || null,
      campos: comparacion.campos,
      ubicacionCorregida: comparacion.ubicacionCorregida,
    };
  }

  const boton = $("btn-guardar"), texto = boton.textContent;
  boton.disabled = true;
  boton.textContent = "Guardando…";
  try {
    await colReportes.doc(reporte.id).update(cambios);
  } catch (error) {
    console.error("No se pudo guardar la validación:", error);
    avisar("No se pudo guardar. Revisa tu conexión e intenta de nuevo.", "error");
    if (estado.actual === reporte) { boton.disabled = false; boton.textContent = texto; }
    return;
  }
  const eraPendiente = reporte.estado === "pendiente";
  avisar(eraPendiente ? "Reporte validado." : "Cambios guardados.", "exito");
  if (eraPendiente) return quitarYSeguir(reporte, true);

  Object.assign(reporte, nuevos, { planoPunto: cambios.planoPunto, estadoHallazgo: seguimiento, validadoPorNombre: nombrePropio(), fechaValidacion: new Date() });
  if (estado.actual === reporte) abrir(reporte);
  else pintarLista();
});

/** Saca el reporte de la bandeja y, si seguía abierto, pasa al siguiente. */
async function quitarYSeguir(reporte, validado) {
  const seguiaAbierto = estado.actual === reporte;
  const lugar = Math.max(0, estado.registros.indexOf(reporte));
  if (seguiaAbierto) estado.editado = false;
  if (reporte.estado !== estado.bandeja) return seguiaAbierto && cerrarDetalle();
  await sacarDeBandeja([reporte.id], validado);
  if (estado.actual !== reporte) return;
  const siguiente = estado.registros[lugar] || estado.registros[lugar - 1];
  if (siguiente) abrir(siguiente);
  else cerrarDetalle();
}

/* ---------- Eliminar (solo admin) ---------- */

$("btn-eliminar").addEventListener("click", async () => {
  const reporte = estado.actual;
  if (!confirm(`¿Eliminar el reporte de "${reporte.zona}"? No se puede deshacer.`)) return;
  const boton = $("btn-eliminar");
  boton.disabled = true;
  try {
    // Copia completa en "registrosEliminados" y borrado en el mismo lote.
    const ref = colReportes.doc(reporte.id);
    const lote = db.batch();
    lote.set(db.collection("registrosEliminados").doc(), {
      modulo: "Reporte de hallazgo",
      coleccion: "reportes",
      idOriginal: reporte.id,
      datos: (await ref.get()).data() || {},
      eliminadoPor: usuario.uid,
      eliminadoPorNombre: nombrePropio() || "",
      eliminadoEn: firebase.firestore.FieldValue.serverTimestamp(),
    });
    lote.delete(ref);
    await lote.commit();
    avisar("Reporte eliminado.", "exito");
    await quitarYSeguir(reporte, false);
  } catch (error) {
    console.error("No se pudo eliminar el reporte:", error);
    avisar("No se pudo eliminar. Revisa tu conexión e intenta de nuevo.", "error");
  } finally {
    boton.disabled = false;
  }
});

/* ---------- Fotos ---------- */

function pintarFoto(i) {
  estado.foto = i;
  const { fotos } = estado;
  const img = $("d-foto").querySelector("img");
  $("d-foto").disabled = !fotos.length;
  if (fotos.length) {
    img.dataset.original = fotos[i];
    img.src = fotoReducida(fotos[i], 900);
  } else {
    img.removeAttribute("src");
    delete img.dataset.original;
  }
  $("d-miniaturas").innerHTML = fotos.length < 2 ? "" : fotos.map((f, n) => `
    <button type="button" data-foto="${n}" aria-label="Foto ${n + 1} de ${fotos.length}" ${n === i ? 'aria-current="true"' : ""}>
      <img src="${escaparHtml(fotoReducida(f, 112, ",h_112,c_fill"))}" data-original="${escaparHtml(f)}" alt="" />
    </button>`).join("");
}

$("d-miniaturas").addEventListener("click", (evento) => {
  const boton = evento.target.closest("[data-foto]");
  if (boton) pintarFoto(Number(boton.dataset.foto));
});

function verEnGrande(i) {
  const n = estado.fotos.length;
  estado.foto = (i + n) % n;
  visor.querySelector("img").src = estado.fotos[estado.foto];
  visor.classList.toggle("visor--una", n < 2);
}
$("d-foto").addEventListener("click", () => { verEnGrande(estado.foto); visor.showModal(); });
visor.addEventListener("click", (evento) => {
  const accion = evento.target.dataset.visor;
  if (accion === "cerrar" || evento.target === visor) visor.close();
  else if (accion) verEnGrande(estado.foto + Number(accion));
});
visor.addEventListener("keydown", (evento) => {
  if (evento.key === "ArrowLeft") verEnGrande(estado.foto - 1);
  if (evento.key === "ArrowRight") verEnGrande(estado.foto + 1);
});
visor.addEventListener("close", () => pintarFoto(estado.foto));
