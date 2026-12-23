// =========================================================
// historial.js
// Controlador de historial.html: listado paginado, filtros
// y edición/eliminación por rol.
// =========================================================

import { db, FieldValue } from "./firebase-config.js";
import { protegerPagina, cerrarSesion, esAdministrador } from "./auth.js";
import { obtenerConfig, obtenerCatalogoClientes, agregarClienteAlCatalogo } from "./datos.js";
import {
  traerLiberaciones, leerLiberacion, leerMesCompleto, cumpleFiltros, contarLiberaciones,
} from "./consultas.js";
import { mostrarToast, escaparHtml, formatearFechaCorta, iniciales } from "./utils.js";

const TANDA_MOVIL = 10; // registros que trae "Cargar más" en el celular
const ALTO_FILA = 42; // px, igual que .hist__tabla td en estilos.css
const FILAS_MINIMAS = 4;

const textoUsuario = document.getElementById("texto-usuario");
const btnSalir = document.getElementById("btn-salir");
const linkAdmin = document.getElementById("link-admin");

const filtroMes = document.getElementById("filtro-mes");
const filtroMaquina = document.getElementById("filtro-maquina");
const filtroTurno = document.getElementById("filtro-turno");
const filtroBusqueda = document.getElementById("filtro-busqueda");
const sugerencias = document.getElementById("sugerencias");
const filtroResultado = document.getElementById("filtro-resultado");
const btnLimpiarFiltros = document.getElementById("btn-limpiar-filtros");

const tituloLista = document.getElementById("titulo-lista");
const listaTarjetas = document.getElementById("lista-tarjetas");
const cuerpoTabla = document.getElementById("cuerpo-tabla");
const btnCargarMas = document.getElementById("btn-cargar-mas");
const paginas = document.getElementById("paginas");
const paginasTexto = document.getElementById("paginas-texto");
const btnPaginaAnterior = document.getElementById("btn-pagina-anterior");
const btnPaginaSiguiente = document.getElementById("btn-pagina-siguiente");

const vistaLista = document.getElementById("vista-lista");
const vistaDetalle = document.getElementById("vista-detalle");
const btnVolverDetalle = document.getElementById("btn-volver-detalle");
const detalleContenido = document.getElementById("detalle-contenido");
const detalleAcciones = document.getElementById("detalle-acciones");

const modalEditar = document.getElementById("modal-editar");
const btnCerrarModal = document.getElementById("btn-cerrar-modal");
const editMaquina = document.getElementById("edit-maquina");
const editOrden = document.getElementById("edit-orden");
const editCliente = document.getElementById("edit-cliente");
const editPreguntasContenedor = document.getElementById("edit-preguntas-contenedor");
const editObservaciones = document.getElementById("edit-observaciones");
const btnGuardarEdicion = document.getElementById("btn-guardar-edicion");

function mesActualISO() {
  const hoy = new Date();
  return `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, "0")}`;
}

const estado = {
  usuario: null,
  perfil: null,
  esAdmin: false,
  maquinas: [],
  registros: [], // lo leído hasta ahora de la consulta actual, en orden
  cursor: null, // último documento leído: de ahí sigue la próxima página
  hayMas: false,
  total: null, // conteos del servidor para los filtros actuales (null = sin dato)
  conNo: null,
  iniciada: false, // ya se hizo la primera consulta de la lista
  suelto: null, // registro abierto por enlace, que puede no estar en la lista
  resultado: "", // "" todas · "si" cumplen · "no" con algún NO
  busqueda: null, // { tipo: "orden"|"cliente"|"inspector"|"prefijo", valor, texto }
  pagina: 0, // escritorio: página de la tabla (las filas que caben en pantalla)
  cargando: false,
  editandoId: null,
  editandoRespuestas: [], // [{ preguntaId, texto, valor }] del registro que se está editando
  detalleId: null,
};

/* ---------------------------------------------------------
   Arranque
   --------------------------------------------------------- */

protegerPagina(async ({ user, perfil }) => {
  estado.usuario = user;
  estado.perfil = perfil;
  estado.esAdmin = esAdministrador(perfil.rol);
  textoUsuario.textContent = `${perfil.nombre || user.email} (${iniciales(perfil.nombre || user.email)})`;
  if (estado.esAdmin) linkAdmin.classList.remove("oculto");

  try {
    const config = await obtenerConfig();
    estado.maquinas = config.maquinas;
    poblarFiltroMaquina();
    poblarSelectMaquinaEdicion();
  } catch (error) {
    console.error("No se pudo cargar la configuración de SIG-FO-101:", error);
  }

  filtroMes.value = mesActualISO();
  // Con ?ver= (enlace o página recargada) se lee solo ese registro; la lista
  // se consulta hasta que se vuelve a ella.
  if (idEnUrl()) await mostrarSegunUrl();
  else await consultar();
});

btnSalir.addEventListener("click", () => cerrarSesion());

/* ---------------------------------------------------------
   Dirección de la página: historial.html (lista) o
   historial.html?ver=<id> (detalle)
   --------------------------------------------------------- */

function idEnUrl() {
  return new URLSearchParams(window.location.search).get("ver");
}

function registroPorId(id) {
  return estado.registros.find((r) => r.id === id) || (estado.suelto?.id === id ? estado.suelto : null);
}

/** Deja en pantalla lo que dice la dirección (al cargar, y con Atrás/Adelante). */
async function mostrarSegunUrl() {
  const id = idEnUrl();
  if (id && !registroPorId(id)) {
    try {
      estado.suelto = await leerLiberacion(id);
    } catch (error) {
      console.warn("No se pudo leer el registro del enlace:", error);
    }
    if (idEnUrl() !== id) return; // se navegó a otro lado mientras cargaba
    if (estado.suelto?.id === id && !estado.iniciada) filtroMes.value = String(estado.suelto.fecha).slice(0, 7);
  }
  if (id && registroPorId(id)) {
    abrirDetalle(id);
    return;
  }
  if (id) {
    mostrarToast("Ese registro no existe o ya fue eliminado.", "error");
    history.replaceState(null, "", "historial.html");
  }
  if (estado.detalleId) cerrarDetalle();
  else if (!estado.iniciada) await consultar();
}

window.addEventListener("popstate", () => {
  if (!modalEditar.classList.contains("oculto")) cerrarModalEditar();
  mostrarSegunUrl();
});

function poblarFiltroMaquina() {
  estado.maquinas.forEach((maquina) => {
    const opcion = document.createElement("option");
    opcion.value = maquina;
    opcion.textContent = maquina;
    filtroMaquina.appendChild(opcion);
  });
}

/* ---------------------------------------------------------
   Consulta por mes + filtro/búsqueda y paginación en cliente
   --------------------------------------------------------- */

function rangoDelMes(mesISO) {
  const [anio, mes] = mesISO.split("-").map(Number);
  const inicio = `${mesISO}-01`;
  const ultimoDia = new Date(anio, mes, 0).getDate();
  const fin = `${mesISO}-${String(ultimoDia).padStart(2, "0")}`;
  return { inicio, fin };
}

// Cada filtro es una consulta a Firestore que trae solo la página visible.
// La espera junta los cambios seguidos (flechas del mes, por ejemplo).
let espera = null;
function consultarPronto() {
  clearTimeout(espera);
  espera = setTimeout(consultar, 350);
}
filtroMes.addEventListener("change", () => {
  if (!filtroMes.value) filtroMes.value = mesActualISO();
  consultarPronto();
});
filtroMaquina.addEventListener("change", consultarPronto);
filtroTurno.addEventListener("change", consultarPronto);

filtroResultado.addEventListener("click", (evento) => {
  const boton = evento.target.closest("[data-resultado]");
  if (!boton || boton.dataset.resultado === estado.resultado) return;
  estado.resultado = boton.dataset.resultado;
  consultar({ conservarConteos: true });
});

btnLimpiarFiltros.addEventListener("click", () => {
  filtroMes.value = mesActualISO();
  filtroMaquina.value = "";
  filtroTurno.value = "";
  filtroBusqueda.value = "";
  estado.busqueda = null;
  estado.resultado = "";
  consultar();
});

/** La búsqueda por orden o por inicio de nombre recorre todos los meses. */
function esBusquedaGlobal() {
  return estado.busqueda?.tipo === "orden" || estado.busqueda?.tipo === "prefijo";
}

function filtrosActuales({ conResultado = true } = {}) {
  const { inicio, fin } = rangoDelMes(filtroMes.value || mesActualISO());
  const { tipo, valor } = estado.busqueda || {};
  return {
    inicio, fin,
    maquina: filtroMaquina.value,
    turno: filtroTurno.value ? Number(filtroTurno.value) : undefined,
    cumple: conResultado && estado.resultado ? estado.resultado === "si" : undefined,
    cliente: tipo === "cliente" ? valor : undefined,
    inspectorUid: tipo === "inspector" ? valor : undefined,
    prefijo: esBusquedaGlobal() ? { campo: tipo === "orden" ? "ordenNo" : "cliente", texto: valor } : undefined,
  };
}

let consultaActual = 0;
let mesDeRespaldo = null; // { inicio, registros }: solo si falta un índice

/** Empieza de cero con los filtros de la pantalla. */
async function consultar({ conservarConteos = false } = {}) {
  clearTimeout(espera);
  const consulta = ++consultaActual; // las respuestas de una consulta anterior se descartan
  Object.assign(estado, { registros: [], cursor: null, hayMas: true, pagina: 0, cargando: true, iniciada: true });
  if (!conservarConteos) Object.assign(estado, { total: null, conNo: null });

  pintarResumen();
  [filtroMes, filtroMaquina, filtroTurno].forEach((c) => { c.disabled = esBusquedaGlobal(); });
  listaTarjetas.innerHTML = '<p class="estado-vacio">Cargando liberaciones…</p>';
  cuerpoTabla.innerHTML = `<tr><td colspan="8" class="hist__vacio">Cargando liberaciones…</td></tr>`;
  paginas.classList.add("oculto");
  btnCargarMas.classList.add("oculto");

  if (!conservarConteos) contar(consulta);
  try {
    await traerMas(esEscritorio() ? filasQueCaben() : TANDA_MOVIL);
  } catch (error) {
    if (consulta !== consultaActual) return;
    console.error("Error al cargar el historial:", error);
    mostrarToast(`No se pudieron cargar las liberaciones. ${error.message || ""}`, "error");
    estado.hayMas = false;
  }
  if (consulta !== consultaActual) return;
  estado.cargando = false;
  render();
}

/** Lee `cantidad` registros más, a continuación de los que ya hay. */
async function traerMas(cantidad) {
  const consulta = consultaActual;
  const filtros = filtrosActuales();
  try {
    const { registros, cursor } = await traerLiberaciones(filtros, cantidad, estado.cursor);
    if (consulta !== consultaActual) return;
    estado.registros.push(...registros);
    estado.cursor = cursor;
    estado.hayMas = registros.length === cantidad;
  } catch (error) {
    if (error?.code !== "failed-precondition" || filtros.prefijo) throw error;
    // Falta un índice: se sigue trabajando con el mes completo (más lecturas).
    console.warn("Falta un índice de Firestore para esta consulta. Créalo con el enlace de este mensaje:", error.message);
    if (mesDeRespaldo?.inicio !== filtros.inicio) {
      mesDeRespaldo = { inicio: filtros.inicio, registros: await leerMesCompleto(filtros.inicio, filtros.fin) };
    }
    if (consulta !== consultaActual) return;
    const base = mesDeRespaldo.registros.filter((r) => cumpleFiltros(r, filtrosActuales({ conResultado: false })));
    estado.registros = base.filter((r) => cumpleFiltros(r, filtros));
    estado.hayMas = false;
    estado.total = base.length;
    estado.conNo = base.filter((r) => r.limpiezaSanitizacion === false).length;
  }
  recordarNombres(estado.registros);
}

/** Total y cuántas tienen algún NO, contados por el servidor. */
async function contar(consulta = consultaActual) {
  if (esBusquedaGlobal()) return;
  const filtros = filtrosActuales({ conResultado: false });
  const [total, conNo] = await Promise.all([
    contarLiberaciones(filtros),
    contarLiberaciones({ ...filtros, cumple: false }),
  ]);
  if (consulta !== consultaActual || total === null || conNo === null) return;
  Object.assign(estado, { total, conNo });
  if (!estado.cargando && !estado.detalleId) render();
  else pintarResumen();
}

/** Cuántos registros hay en total con el resultado elegido (null = no se sabe). */
function totalLista() {
  if (!estado.hayMas && !estado.cargando) return estado.registros.length;
  if (estado.total === null) return null;
  if (estado.resultado === "no") return estado.conNo;
  return estado.resultado === "si" ? estado.total - estado.conNo : estado.total;
}

function esEscritorio() {
  return window.matchMedia("(min-width: 900px)").matches;
}

btnCargarMas.addEventListener("click", () => conBotonOcupado(btnCargarMas, async () => {
  await traerMas(TANDA_MOVIL);
}));

btnPaginaAnterior.addEventListener("click", () => { estado.pagina -= 1; render(); });
btnPaginaSiguiente.addEventListener("click", () => conBotonOcupado(btnPaginaSiguiente, async () => {
  const porPagina = filasQueCaben();
  const hasta = (estado.pagina + 2) * porPagina;
  // Volver a una página ya vista, o avanzar otra vez, no la vuelve a leer.
  if (estado.registros.length < hasta && estado.hayMas) await traerMas(hasta - estado.registros.length);
  if (estado.registros.length > (estado.pagina + 1) * porPagina) estado.pagina += 1;
}));

async function conBotonOcupado(boton, tarea) {
  const consulta = consultaActual;
  boton.disabled = true;
  try {
    await tarea();
  } catch (error) {
    console.error("Error al cargar más registros:", error);
    mostrarToast(`No se pudieron cargar más registros. ${error.message || ""}`, "error");
  } finally {
    boton.disabled = false;
    if (consulta === consultaActual) render();
  }
}

/** Completa la página visible si le faltan filas (pantalla más grande, registro eliminado). */
async function completarPagina() {
  if (estado.detalleId || estado.cargando || !esEscritorio()) return render();
  const faltan = (estado.pagina + 1) * filasQueCaben() - estado.registros.length;
  if (faltan > 0 && estado.hayMas) {
    try { await traerMas(faltan); } catch (error) { console.warn("No se pudo completar la página:", error); }
  }
  render();
}

let filasAntes = 0;
let esperaTamano = null;
window.addEventListener("resize", () => {
  clearTimeout(esperaTamano);
  esperaTamano = setTimeout(() => {
    if (estado.detalleId || estado.cargando || !estado.iniciada) return;
    // Se mantiene a la vista el primer registro de la página actual.
    if (filasAntes) estado.pagina = Math.floor((estado.pagina * filasAntes) / filasQueCaben());
    completarPagina();
  }, 150);
});

/* ---------------------------------------------------------
   Búsqueda: primero se sugiere (catálogo de clientes, inspectores) y al
   elegir se hace UNA consulta exacta. Escribir no consulta liberaciones.
   --------------------------------------------------------- */

const nombres = { clientes: new Set(), inspectores: new Map(), catalogo: null, pedidos: null };

const sinTildes = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** Los clientes e inspectores de lo ya leído también sirven para sugerir. */
function recordarNombres(registros) {
  registros.forEach((r) => {
    if (r.cliente) nombres.clientes.add(r.cliente);
    if (r.inspectorUid && r.inspectorNombre) nombres.inspectores.set(r.inspectorUid, r.inspectorNombre);
  });
}

/** Se pide una sola vez, al empezar a buscar: 1 documento de catálogo (y los usuarios, si es gestión). */
function pedirNombres() {
  if (nombres.pedidos) return nombres.pedidos;
  nombres.inspectores.set(estado.usuario.uid, estado.perfil.nombre || estado.usuario.email);
  nombres.pedidos = Promise.all([
    obtenerCatalogoClientes().then((lista) => {
      nombres.catalogo = new Set(lista);
      // Clientes anteriores al catálogo: se agregan al encontrarlos.
      nombres.clientes.forEach((c) => {
        if (!nombres.catalogo.has(c)) agregarClienteAlCatalogo(c).catch(() => {});
      });
      lista.forEach((c) => nombres.clientes.add(c));
    }).catch((e) => console.warn("No se pudo leer el catálogo de clientes:", e)),
    estado.esAdmin
      ? db.collection("usuarios").get().then((snap) => snap.docs.forEach((d) => {
          if (d.data().nombre) nombres.inspectores.set(d.id, d.data().nombre);
        })).catch((e) => console.warn("No se pudo leer la lista de inspectores:", e))
      : null,
  ]);
  return nombres.pedidos;
}

function opcionesDeBusqueda(texto) {
  const t = sinTildes(texto);
  const opciones = [];
  if (/\d/.test(texto)) {
    opciones.push({ tipo: "orden", valor: texto, texto, etiqueta: "Orden", detalle: "todos los meses" });
  }
  const clientes = [...nombres.clientes].filter((c) => sinTildes(c).includes(t)).sort((a, b) => a.localeCompare(b));
  clientes.slice(0, 6).forEach((c) => opciones.push({ tipo: "cliente", valor: c, texto: c, etiqueta: "Cliente" }));
  [...nombres.inspectores].filter(([, n]) => sinTildes(n).includes(t)).slice(0, 4)
    .forEach(([uid, n]) => opciones.push({ tipo: "inspector", valor: uid, texto: n, etiqueta: "Inspector" }));
  if (!clientes.length) {
    const prefijo = texto.toUpperCase();
    opciones.push({ tipo: "prefijo", valor: prefijo, texto: prefijo, etiqueta: "Cliente que empieza con", detalle: "todos los meses" });
  }
  return opciones;
}

let opciones = [];
let opcionActiva = 0;

function pintarSugerencias() {
  const texto = filtroBusqueda.value.trim();
  const abierta = texto.length >= 2 && document.activeElement === filtroBusqueda && texto !== estado.busqueda?.texto;
  opciones = abierta ? opcionesDeBusqueda(texto) : [];
  opcionActiva = Math.min(opcionActiva, Math.max(0, opciones.length - 1));
  sugerencias.classList.toggle("oculto", !opciones.length);
  filtroBusqueda.setAttribute("aria-expanded", String(opciones.length > 0));
  if (opciones.length) filtroBusqueda.setAttribute("aria-activedescendant", `sugerencia-${opcionActiva}`);
  else filtroBusqueda.removeAttribute("aria-activedescendant");
  sugerencias.innerHTML = opciones.map((o, i) => `
    <li id="sugerencia-${i}" role="option" data-i="${i}" aria-selected="${i === opcionActiva}">
      <small>${o.etiqueta}${o.detalle ? ` · ${o.detalle}` : ""}</small>${escaparHtml(o.texto)}
    </li>`).join("");
}

function elegirSugerencia(i) {
  const opcion = opciones[i];
  if (!opcion) return;
  estado.busqueda = opcion;
  if (esBusquedaGlobal()) estado.resultado = "";
  filtroBusqueda.value = opcion.texto;
  pintarSugerencias();
  consultar();
}

filtroBusqueda.addEventListener("input", () => {
  opcionActiva = 0;
  if (!filtroBusqueda.value.trim() && estado.busqueda) {
    estado.busqueda = null;
    consultar();
  }
  if (filtroBusqueda.value.trim().length >= 2) pedirNombres().then(pintarSugerencias);
  pintarSugerencias();
});
filtroBusqueda.addEventListener("focus", pintarSugerencias);
filtroBusqueda.addEventListener("blur", pintarSugerencias);
filtroBusqueda.addEventListener("keydown", (evento) => {
  if (!opciones.length) return;
  if (evento.key === "ArrowDown" || evento.key === "ArrowUp") {
    evento.preventDefault();
    opcionActiva = (opcionActiva + (evento.key === "ArrowDown" ? 1 : -1) + opciones.length) % opciones.length;
    pintarSugerencias();
  } else if (evento.key === "Enter") {
    evento.preventDefault();
    elegirSugerencia(opcionActiva);
  } else if (evento.key === "Escape") {
    evento.preventDefault();
    opciones = [];
    sugerencias.classList.add("oculto");
    filtroBusqueda.setAttribute("aria-expanded", "false");
  }
});
// mousedown: se elige antes de que el campo pierda el foco y la lista se cierre.
sugerencias.addEventListener("mousedown", (evento) => {
  evento.preventDefault();
  const li = evento.target.closest("[data-i]");
  if (li) elegirSugerencia(Number(li.dataset.i));
});

function hayFiltros() {
  return Boolean(filtroMaquina.value || filtroTurno.value || estado.busqueda || estado.resultado)
    || filtroMes.value !== mesActualISO();
}

/* ---------------------------------------------------------
   Render: lista (celular) + tabla (escritorio) — solo lectura.
   Editar y eliminar viven en la vista de detalle.
   --------------------------------------------------------- */

/** "Mié 23/12": el mes y el año ya están en el filtro y en el título. */
function fechaLista(iso) {
  const [a, m, d] = String(iso || "").split("-").map(Number);
  if (!a || !m || !d) return "—";
  const dia = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"][new Date(a, m - 1, d).getDay()];
  return `${dia} ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
}

function nombreMes(mesISO) {
  const [a, m] = mesISO.split("-").map(Number);
  return new Date(a, m - 1, 1).toLocaleDateString("es", { month: "long", year: "numeric" });
}

/** Filas que caben entre la cabecera de la tabla y la barra inferior. */
function filasQueCaben() {
  const inicio = cuerpoTabla.getBoundingClientRect().top + window.scrollY;
  const barraInferior = document.querySelector(".nav-inferior").offsetHeight;
  const pieTabla = 74; // botones de página + margen de la tarjeta
  return Math.max(FILAS_MINIMAS, Math.floor((window.innerHeight - barraInferior - pieTabla - inicio) / ALTO_FILA));
}

/** Título, botón de limpiar y conteos por resultado. */
function pintarResumen() {
  const total = totalLista();
  const cantidad = total === null ? "Liberaciones" : `${total} ${total === 1 ? "liberación" : "liberaciones"}`;
  const { tipo, texto } = estado.busqueda || {};
  tituloLista.textContent = tipo === "orden" ? `${cantidad} con orden ${texto}, en todos los meses`
    : tipo === "prefijo" ? `${cantidad} de clientes que empiezan con ${texto}, en todos los meses`
    : `${cantidad} en ${nombreMes(filtroMes.value || mesActualISO())}`;
  btnLimpiarFiltros.classList.toggle("oculto", !hayFiltros());

  filtroResultado.classList.toggle("oculto", esBusquedaGlobal());
  filtroResultado.querySelectorAll("[data-resultado]").forEach((boton) => {
    boton.setAttribute("aria-pressed", String(boton.dataset.resultado === estado.resultado));
  });
  const hay = estado.total !== null;
  filtroResultado.querySelector('[data-resultado="si"] b').textContent = hay ? estado.total - estado.conNo : "";
  filtroResultado.querySelector('[data-resultado="no"] b').textContent = hay ? estado.conNo : "";
}

function render() {
  pintarResumen();
  const registros = estado.registros;

  if (registros.length === 0) {
    const mensaje = estado.busqueda || estado.resultado || filtroMaquina.value || filtroTurno.value
      ? "Ninguna liberación coincide con la búsqueda."
      : "No hay liberaciones en este mes.";
    listaTarjetas.innerHTML = `<p class="estado-vacio">${mensaje}</p>`;
    cuerpoTabla.innerHTML = `<tr><td colspan="8" class="hist__vacio">${mensaje}</td></tr>`;
    btnCargarMas.classList.add("oculto");
    paginas.classList.add("oculto");
    return;
  }

  const total = totalLista();
  const quedan = estado.hayMas && (total === null || registros.length < total);
  listaTarjetas.innerHTML = registros.map(filaMovilHtml).join("");
  btnCargarMas.classList.toggle("oculto", !quedan);

  const porPagina = filasQueCaben();
  filasAntes = porPagina;
  estado.pagina = Math.min(Math.max(estado.pagina, 0), Math.ceil(registros.length / porPagina) - 1);
  const desde = estado.pagina * porPagina;
  const hasta = Math.min(desde + porPagina, registros.length);
  cuerpoTabla.innerHTML = registros.slice(desde, hasta).map(filaTablaHtml).join("");
  const haySiguiente = hasta < registros.length || quedan;
  paginas.classList.toggle("oculto", estado.pagina === 0 && !haySiguiente);
  paginasTexto.textContent = `${desde + 1}–${hasta}${total === null ? "" : ` de ${total}`}`;
  btnPaginaAnterior.disabled = estado.pagina === 0;
  btnPaginaSiguiente.disabled = !haySiguiente;

  vincularAcciones();
}

function resultadoHtml(registro) {
  const cumple = Boolean(registro.limpiezaSanitizacion);
  return `<span class="hist__sello ${cumple ? "" : "hist__sello--no"}">${cumple ? ICONO_SI : ICONO_NO}${cumple ? "SÍ" : "NO"}</span>`;
}

function badgeCorregido(registro) {
  return registro.editadoEn ? '<span class="badge badge-corregido">Corregido</span>' : "";
}

function filaMovilHtml(r) {
  return `
    <button type="button" class="hist__fila" data-id="${r.id}" data-accion="ver">
      <span class="hist__fila-texto">
        <span class="hist__fila-titulo"><strong>${escaparHtml(r.maquina)}</strong> ${badgeCorregido(r)}</span>
        <span class="hist__fila-cliente">${escaparHtml(r.cliente || "—")}</span>
        <span class="hist__fila-meta">${fechaLista(r.fecha)} · T${escaparHtml(String(r.turno))} · ${escaparHtml(r.ordenNo || "—")} · ${escaparHtml(r.inspectorNombre || "—")}</span>
      </span>
      ${resultadoHtml(r)}
    </button>`;
}

function filaTablaHtml(r) {
  const cliente = escaparHtml(r.cliente || "—");
  const inspector = escaparHtml(r.inspectorNombre || "—");
  return `
    <tr data-id="${r.id}" data-accion="ver" class="${r.limpiezaSanitizacion ? "" : "hist__tr--no"}">
      <td>${fechaLista(r.fecha)}</td>
      <td>${escaparHtml(String(r.turno))}</td>
      <td><strong>${escaparHtml(r.maquina)}</strong> ${badgeCorregido(r)}</td>
      <td>${escaparHtml(r.ordenNo || "—")}</td>
      <td title="${cliente}">${cliente}</td>
      <td title="${inspector}">${inspector}</td>
      <td>${resultadoHtml(r)}</td>
      <td><button type="button" class="hist__ver" data-accion="ver" data-id="${r.id}" aria-label="Ver ${escaparHtml(r.maquina)}, orden ${escaparHtml(r.ordenNo || "sin número")}">›</button></td>
    </tr>`;
}

function vincularAcciones() {
  document.querySelectorAll('#vista-lista [data-accion="ver"]').forEach((el) => {
    el.addEventListener("click", (evento) => {
      // Evita doble navegación: el botón ">" vive dentro de la fila, que también abre.
      evento.stopPropagation();
      abrirDetalle(el.dataset.id);
    });
  });
}

/* ---------------------------------------------------------
   Vista de detalle: aquí viven Editar y Eliminar
   --------------------------------------------------------- */

function puedeEditar(registro) {
  return estado.esAdmin || registro.inspectorUid === estado.usuario.uid;
}

const ICONO_SI = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
const ICONO_NO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17"/></svg>';

function datoHtml(etiqueta, valor, clase = "") {
  return `
    <div class="detalle__dato ${clase}">
      <dt>${escaparHtml(etiqueta)}</dt>
      <dd>${escaparHtml(valor || "—")}</dd>
    </div>`;
}

function respuestaHtml(r) {
  return `
    <li class="detalle__respuesta ${r.valor ? "" : "detalle__respuesta--no"} ${String(r.texto || "").length > 28 ? "detalle__respuesta--larga" : ""}">
      <span class="detalle__icono">${r.valor ? ICONO_SI : ICONO_NO}</span>
      <span class="detalle__texto">${escaparHtml(r.texto)}</span>
      <strong>${r.valor ? "SÍ" : "NO"}</strong>
    </li>`;
}

/** Resumen del veredicto: "7 de 7 puntos cumplen" / "1 de 7 puntos no cumple". */
function resumenRespuestas(respuestas) {
  const total = respuestas.length;
  if (!total) return "Sin preguntas individuales guardadas";
  const fallas = respuestas.filter((r) => !r.valor).length;
  if (!fallas) return `${total} de ${total} puntos cumplen`;
  return `${fallas} de ${total} puntos no cumple${fallas === 1 ? "" : "n"}`;
}

// Posición de la lista al abrir un detalle, para volver al mismo renglón.
let scrollLista = 0;

/**
 * Detalle pensado para verse completo sin desplazar la página: datos y
 * observaciones a un lado, las respuestas al otro (en el celular, apilados
 * y compactos) y las acciones en la barra de arriba, siempre a la vista.
 */
function abrirDetalle(id) {
  const registro = registroPorId(id);
  if (!registro) return;
  if (!estado.detalleId) scrollLista = window.scrollY;
  estado.detalleId = id;

  vistaLista.classList.add("oculto");
  vistaDetalle.classList.remove("oculto");
  window.scrollTo(0, 0);

  const respuestas = registro.respuestas || [];
  const cumple = Boolean(registro.limpiezaSanitizacion);

  detalleContenido.innerHTML = `
    <header class="detalle__cabecera ${cumple ? "" : "detalle__cabecera--no"}">
      <span class="detalle__sello">${cumple ? ICONO_SI : ICONO_NO}</span>
      <div class="detalle__titulos">
        <h2>${escaparHtml(registro.maquina)} ${badgeCorregido(registro)}</h2>
        <p>Limpieza y sanitización: <strong>${cumple ? "SÍ" : "NO"}</strong> · ${resumenRespuestas(respuestas)}</p>
      </div>
    </header>
    <div class="detalle__cuerpo ${respuestas.length ? "" : "detalle__cuerpo--simple"}">
      <div class="detalle__datos">
        <dl>
          ${datoHtml("Fecha", formatearFechaCorta(registro.fecha))}
          ${datoHtml("Turno", String(registro.turno))}
          ${datoHtml("Orden", registro.ordenNo)}
          ${datoHtml("Cliente", registro.cliente, "detalle__dato--ancho detalle__dato--fila")}
          ${datoHtml("Inspector", registro.inspectorNombre, "detalle__dato--ancho detalle__dato--fila")}
          ${registro.observaciones ? datoHtml("Observaciones", registro.observaciones, "detalle__dato--ancho detalle__dato--nota") : ""}
        </dl>
      </div>
      ${respuestas.length ? `
        <section class="detalle__respuestas" aria-label="Limpieza y Sanitización">
          <h3>Limpieza y Sanitización</h3>
          <ul>${respuestas.map(respuestaHtml).join("")}</ul>
        </section>` : ""}
    </div>
  `;

  const permitido = puedeEditar(registro);
  detalleAcciones.innerHTML = `
    ${permitido ? `<button type="button" class="btn btn-secundario btn-sm btn-ancho-auto" id="btn-editar-detalle"><span>Editar<span class="detalle-barra__extra"> registro</span></span></button>` : ""}
    ${estado.esAdmin ? `<button type="button" class="btn btn-peligro btn-sm btn-ancho-auto" id="btn-eliminar-detalle"><span>Eliminar<span class="detalle-barra__extra"> registro</span></span></button>` : ""}
  `;
  const btnEditarDetalle = document.getElementById("btn-editar-detalle");
  if (btnEditarDetalle) btnEditarDetalle.addEventListener("click", () => abrirModalEditar(id));
  const btnEliminarDetalle = document.getElementById("btn-eliminar-detalle");
  if (btnEliminarDetalle) btnEliminarDetalle.addEventListener("click", () => eliminarRegistro(id));

  // Con el nombre del archivo: la página usa <base>, y un "?ver=" suelto se
  // resuelve contra /hub/sig-fo-101/, que es la pantalla de captura.
  if (idEnUrl() !== id) history.pushState(null, "", `historial.html?ver=${encodeURIComponent(id)}`);
}

function cerrarDetalle() {
  estado.detalleId = null;
  vistaDetalle.classList.add("oculto");
  vistaLista.classList.remove("oculto");
  // Con la lista a la vista ya se puede medir cuántas filas caben.
  if (estado.iniciada) completarPagina();
  else consultar();
  window.scrollTo(0, scrollLista);
  if (idEnUrl()) history.pushState(null, "", "historial.html");
}

btnVolverDetalle.addEventListener("click", cerrarDetalle);

/* ---------------------------------------------------------
   Editar (autor propio, o cualquiera si es administrador)
   --------------------------------------------------------- */

function poblarSelectMaquinaEdicion() {
  editMaquina.innerHTML = estado.maquinas.map((m) => `<option value="${m}">${m}</option>`).join("");
}

/**
 * Reconstruye la lista de toggles SI/NO a partir de las respuestas
 * GUARDADAS en el registro (no de la configuración vigente): si el admin
 * agregó o quitó preguntas después, un registro viejo se sigue editando
 * con las preguntas que de verdad tenía al momento de liberarse.
 */
function renderPreguntasEdicion() {
  if (estado.editandoRespuestas.length === 0) {
    editPreguntasContenedor.innerHTML =
      '<p class="texto-suave texto-sm mb-0">Este registro no tiene preguntas individuales guardadas.</p>';
    return;
  }

  editPreguntasContenedor.innerHTML = estado.editandoRespuestas
    .map(
      (r, indice) => `
      <div class="pregunta-fila" data-indice="${indice}">
        <span class="pregunta-fila__texto">${escaparHtml(r.texto)}</span>
        <div class="toggle-si-no toggle-si-no--sm" role="group" aria-label="${escaparHtml(r.texto)}">
          <button type="button" class="toggle-si-no__opcion ${r.valor ? "activo" : ""}" data-valor="si">SÍ</button>
          <button type="button" class="toggle-si-no__opcion ${!r.valor ? "activo" : ""}" data-valor="no">NO</button>
        </div>
      </div>`
    )
    .join("");

  editPreguntasContenedor.querySelectorAll(".pregunta-fila").forEach((fila) => {
    const indice = Number(fila.dataset.indice);
    fila.querySelectorAll(".toggle-si-no__opcion").forEach((boton) => {
      boton.addEventListener("click", () => {
        estado.editandoRespuestas[indice].valor = boton.dataset.valor === "si";
        fila.querySelectorAll(".toggle-si-no__opcion").forEach((o) => o.classList.toggle("activo", o === boton));
      });
    });
  });
}

function editandoTodoEnSi() {
  return estado.editandoRespuestas.every((r) => r.valor);
}

function abrirModalEditar(id) {
  const registro = registroPorId(id);
  if (!registro) return;
  if (!puedeEditar(registro)) {
    mostrarToast("Solo puedes corregir tus propios registros.", "error");
    return;
  }

  estado.editandoId = id;
  editMaquina.value = registro.maquina;
  editOrden.value = registro.ordenNo;
  editCliente.value = registro.cliente;
  estado.editandoRespuestas = (registro.respuestas || []).map((r) => ({ ...r }));
  renderPreguntasEdicion();
  editObservaciones.value = registro.observaciones || "";

  modalEditar.classList.remove("oculto");
}

function cerrarModalEditar() {
  modalEditar.classList.add("oculto");
  estado.editandoId = null;
}

btnCerrarModal.addEventListener("click", cerrarModalEditar);
modalEditar.addEventListener("click", (evento) => {
  if (evento.target === modalEditar) cerrarModalEditar();
});

btnGuardarEdicion.addEventListener("click", async () => {
  if (!estado.editandoId) return;

  if (!editOrden.value.trim() || !editCliente.value.trim()) {
    mostrarToast("Orden y cliente son obligatorios.", "error");
    return;
  }
  if (!editandoTodoEnSi() && !editObservaciones.value.trim()) {
    mostrarToast("Describe el hallazgo en Observaciones.", "error");
    return;
  }

  const cambios = {
    maquina: editMaquina.value,
    ordenNo: editOrden.value.trim(),
    cliente: editCliente.value.trim(),
    respuestas: estado.editandoRespuestas,
    limpiezaSanitizacion: editandoTodoEnSi(),
    observaciones: editObservaciones.value.trim(),
    editadoPor: estado.usuario.uid,
    editadoEn: FieldValue.serverTimestamp(),
  };

  btnGuardarEdicion.disabled = true;
  btnGuardarEdicion.textContent = "Guardando…";

  try {
    await db.collection("liberaciones").doc(estado.editandoId).update(cambios);

    // Refleja el cambio en memoria sin volver a consultar la lista.
    const registro = registroPorId(estado.editandoId);
    if (registro) {
      Object.assign(registro, cambios, { editadoEn: { toDate: () => new Date() } });
    }
    mesDeRespaldo = null;
    if (estado.iniciada) contar(); // un SÍ/NO corregido cambia los conteos
    if (estado.detalleId === estado.editandoId) abrirDetalle(estado.editandoId);

    mostrarToast("Liberación corregida.", "exito");
    cerrarModalEditar();
  } catch (error) {
    console.error("Error al guardar la corrección:", error);
    mostrarToast(`No se pudo guardar. ${error.message || ""}`, "error");
  } finally {
    btnGuardarEdicion.disabled = false;
    btnGuardarEdicion.textContent = "Guardar corrección";
  }
});

/* ---------------------------------------------------------
   Eliminar (solo administrador)
   --------------------------------------------------------- */

async function eliminarRegistro(id) {
  if (!estado.esAdmin) return;
  const registro = registroPorId(id);
  if (!registro) return;

  const confirmado = confirm(
    `¿Eliminar la liberación de "${registro.maquina}" (Orden ${registro.ordenNo})? Esta acción no se puede deshacer.`
  );
  if (!confirmado) return;

  try {
    // Copia completa del registro en "registrosEliminados" y borrado en el mismo lote.
    const referencia = db.collection("liberaciones").doc(id);
    const lote = db.batch();
    lote.set(db.collection("registrosEliminados").doc(), {
      modulo: "SIG-FO-101 · Liberación de imprentas",
      coleccion: "liberaciones",
      idOriginal: id,
      datos: (await referencia.get()).data() || registro,
      eliminadoPor: estado.usuario.uid,
      eliminadoPorNombre: estado.perfil?.nombre || estado.usuario.email || "",
      eliminadoEn: FieldValue.serverTimestamp(),
    });
    lote.delete(referencia);
    try {
      await lote.commit();
    } catch (errorLote) {
      if (errorLote?.code !== "permission-denied") throw errorLote;
      console.warn("Sin permiso para registrosEliminados; se borra sin dejar copia.", errorLote);
      await referencia.delete();
    }
    estado.registros = estado.registros.filter((r) => r.id !== id);
    if (estado.suelto?.id === id) estado.suelto = null;
    mesDeRespaldo = null;
    if (estado.total !== null) {
      estado.total -= 1;
      if (!registro.limpiezaSanitizacion) estado.conNo -= 1;
    }
    if (estado.detalleId === id) cerrarDetalle();
    mostrarToast("Registro eliminado.", "exito");
  } catch (error) {
    console.error("Error al eliminar:", error);
    mostrarToast(`No se pudo eliminar. ${error.message || ""}`, "error");
  }
}
