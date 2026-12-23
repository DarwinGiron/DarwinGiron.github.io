// =========================================================
// historial.js
// Controlador de historial.html: listado paginado, filtros
// y edición/eliminación por rol.
// =========================================================

import { db, FieldValue } from "./firebase-config.js";
import { protegerPagina, cerrarSesion, esAdministrador } from "./auth.js";
import { obtenerConfig } from "./datos.js";
import { mostrarToast, escaparHtml, formatearFechaCorta, iniciales } from "./utils.js";

const POR_PAGINA = 20; // tanda de "Cargar más" en el celular
const ALTO_FILA = 42; // px, igual que .hist__tabla td en estilos.css
const FILAS_MINIMAS = 4;

const textoUsuario = document.getElementById("texto-usuario");
const btnSalir = document.getElementById("btn-salir");
const linkAdmin = document.getElementById("link-admin");

const filtroMes = document.getElementById("filtro-mes");
const filtroMaquina = document.getElementById("filtro-maquina");
const filtroTurno = document.getElementById("filtro-turno");
const filtroBusqueda = document.getElementById("filtro-busqueda");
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
  mesCargado: null, // mes (YYYY-MM) que está actualmente en registrosDelMes
  registrosDelMes: [], // TODOS los registros del mes cargado, tal como llegan de Firestore (sin filtrar)
  registrosMes: [], // registrosDelMes ya filtrados en el navegador por máquina/turno/búsqueda
  resultado: "", // "" todas · "si" cumplen · "no" con algún NO
  visibles: POR_PAGINA, // celular: cuántos de registrosMes se están mostrando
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

  // Con ?ver= (enlace directo o página recargada) se carga el mes de ESE
  // registro, que puede no ser el actual.
  const idVer = idEnUrl();
  filtroMes.value = (idVer && (await mesDelRegistro(idVer))) || mesActualISO();
  await cargarMes();

  if (idVer && idVer === idEnUrl()) mostrarSegunUrl();
});

btnSalir.addEventListener("click", () => cerrarSesion());

/* ---------------------------------------------------------
   Dirección de la página: historial.html (lista) o
   historial.html?ver=<id> (detalle)
   --------------------------------------------------------- */

function idEnUrl() {
  return new URLSearchParams(window.location.search).get("ver");
}

/** Mes (YYYY-MM) de un registro, leyendo solo ese documento; null si no está. */
async function mesDelRegistro(id) {
  try {
    const snap = await db.collection("liberaciones").doc(id).get();
    return snap.exists ? String(snap.data().fecha || "").slice(0, 7) || null : null;
  } catch (error) {
    console.warn("No se pudo leer el registro del enlace:", error);
    return null;
  }
}

/** Deja en pantalla lo que dice la dirección (al cargar, y con Atrás/Adelante). */
function mostrarSegunUrl() {
  const id = idEnUrl();
  if (id && estado.registrosDelMes.some((r) => r.id === id)) {
    abrirDetalle(id);
    return;
  }
  if (id) {
    mostrarToast("Ese registro no está en la lista cargada o ya fue eliminado.", "error");
    history.replaceState(null, "", "historial.html");
  }
  if (estado.detalleId) cerrarDetalle();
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

// Los filtros se aplican al cambiarlos. Solo el mes consulta Firestore (y solo
// si es distinto del que ya está en memoria); máquina, turno, resultado y
// búsqueda se resuelven en el navegador contra estado.registrosDelMes.
// La espera evita leer un mes de más mientras se teclea o se usan las flechas.
let esperaMes = null;
filtroMes.addEventListener("change", () => {
  clearTimeout(esperaMes);
  esperaMes = setTimeout(cambiarMes, 400);
});

function cambiarMes() {
  if (!filtroMes.value) filtroMes.value = mesActualISO();
  if (filtroMes.value === estado.mesCargado) aplicarFiltros();
  else cargarMes();
}

filtroMaquina.addEventListener("change", () => aplicarFiltros());
filtroTurno.addEventListener("change", () => aplicarFiltros());
filtroBusqueda.addEventListener("input", () => aplicarFiltros());

filtroResultado.addEventListener("click", (evento) => {
  const boton = evento.target.closest("[data-resultado]");
  if (!boton) return;
  estado.resultado = boton.dataset.resultado;
  aplicarFiltros();
});

btnLimpiarFiltros.addEventListener("click", () => {
  clearTimeout(esperaMes);
  filtroMes.value = mesActualISO();
  filtroMaquina.value = "";
  filtroTurno.value = "";
  filtroBusqueda.value = "";
  estado.resultado = "";
  cambiarMes();
});

let cargaActual = 0;

async function cargarMes() {
  const carga = ++cargaActual; // si se cambia de mes otra vez, esta respuesta se descarta
  estado.visibles = POR_PAGINA;
  estado.cargando = true;
  tituloLista.textContent = "Cargando…";
  listaTarjetas.innerHTML = '<p class="estado-vacio">Cargando liberaciones…</p>';
  cuerpoTabla.innerHTML = `<tr><td colspan="8" class="hist__vacio">Cargando liberaciones…</td></tr>`;
  paginas.classList.add("oculto");
  btnCargarMas.classList.add("oculto");

  try {
    const mesISO = filtroMes.value || mesActualISO();
    const { inicio, fin } = rangoDelMes(mesISO);

    // Solo se filtra por rango de fecha en Firestore: máquina, turno y
    // búsqueda se aplican después, en el navegador, sobre este mismo
    // resultado (ver registrosFiltrados/aplicarFiltros). Así, cambiar
    // máquina o turno nunca dispara una nueva consulta mientras el mes
    // elegido sea el que ya está cargado.
    const consulta = db.collection("liberaciones")
      .where("fecha", ">=", inicio)
      .where("fecha", "<=", fin)
      .orderBy("fecha", "desc");

    const snap = await consulta.get();
    if (carga !== cargaActual) return;
    estado.mesCargado = mesISO;
    estado.registrosDelMes = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.timestamp?.toMillis?.() || 0) - (a.timestamp?.toMillis?.() || 0));

    aplicarFiltros();
  } catch (error) {
    if (carga !== cargaActual) return;
    console.error("Error al cargar el historial:", error);
    mostrarToast(`No se pudieron cargar las liberaciones. ${error.message || ""}`, "error");
    estado.mesCargado = filtroMes.value || mesActualISO();
    estado.registrosDelMes = [];
    aplicarFiltros();
  } finally {
    estado.cargando = false;
  }
}

// Aplica los filtros sobre estado.registrosDelMes (ya en memoria, sin volver a
// tocar Firestore) y repinta desde el principio.
function aplicarFiltros() {
  estado.registrosMes = registrosFiltrados();
  estado.visibles = POR_PAGINA;
  estado.pagina = 0;
  render();
}

function hayFiltros() {
  return Boolean(filtroMaquina.value || filtroTurno.value || filtroBusqueda.value.trim() || estado.resultado)
    || filtroMes.value !== mesActualISO();
}

/** Registros del mes según máquina, turno y búsqueda (sin mirar el resultado). */
function registrosSinResultado() {
  const maquina = filtroMaquina.value;
  const turno = filtroTurno.value;
  const termino = filtroBusqueda.value.trim().toLowerCase();

  return estado.registrosDelMes.filter((r) => {
    if (maquina && r.maquina !== maquina) return false;
    if (turno && String(r.turno) !== turno) return false;
    if (!termino) return true;
    return (
      String(r.ordenNo || "").toLowerCase().includes(termino) ||
      String(r.cliente || "").toLowerCase().includes(termino) ||
      String(r.inspectorNombre || "").toLowerCase().includes(termino)
    );
  });
}

function registrosFiltrados() {
  const registros = registrosSinResultado();
  if (!estado.resultado) return registros;
  return registros.filter((r) => Boolean(r.limpiezaSanitizacion) === (estado.resultado === "si"));
}

btnCargarMas.addEventListener("click", () => {
  estado.visibles += POR_PAGINA;
  render();
});

btnPaginaAnterior.addEventListener("click", () => { estado.pagina -= 1; render(); });
btnPaginaSiguiente.addEventListener("click", () => { estado.pagina += 1; render(); });

let esperaTamano = null;
window.addEventListener("resize", () => {
  clearTimeout(esperaTamano);
  esperaTamano = setTimeout(() => { if (!estado.detalleId && !estado.cargando) render(); }, 150);
});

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

function render() {
  // estado.registrosMes ya viene filtrado (ver aplicarFiltros); aquí solo se
  // pagina y se pinta.
  const filtrados = estado.registrosMes;
  const total = filtrados.length;

  tituloLista.textContent =
    `${total} ${total === 1 ? "liberación" : "liberaciones"} en ${nombreMes(estado.mesCargado || mesActualISO())}`;
  btnLimpiarFiltros.classList.toggle("oculto", !hayFiltros());

  const base = registrosSinResultado();
  const cumplen = base.filter((r) => r.limpiezaSanitizacion).length;
  filtroResultado.querySelectorAll("[data-resultado]").forEach((boton) => {
    boton.setAttribute("aria-pressed", String(boton.dataset.resultado === estado.resultado));
  });
  filtroResultado.querySelector('[data-resultado="si"] b').textContent = cumplen;
  filtroResultado.querySelector('[data-resultado="no"] b').textContent = base.length - cumplen;

  if (total === 0) {
    const mensaje = estado.registrosDelMes.length
      ? "Ninguna liberación coincide con los filtros."
      : "No hay liberaciones en este mes.";
    listaTarjetas.innerHTML = `<p class="estado-vacio">${mensaje}</p>`;
    cuerpoTabla.innerHTML = `<tr><td colspan="8" class="hist__vacio">${mensaje}</td></tr>`;
    btnCargarMas.classList.add("oculto");
    paginas.classList.add("oculto");
    return;
  }

  listaTarjetas.innerHTML = filtrados.slice(0, estado.visibles).map(filaMovilHtml).join("");
  btnCargarMas.classList.toggle("oculto", estado.visibles >= total);

  const porPagina = filasQueCaben();
  const ultima = Math.ceil(total / porPagina) - 1;
  estado.pagina = Math.min(Math.max(estado.pagina, 0), ultima);
  const desde = estado.pagina * porPagina;
  cuerpoTabla.innerHTML = filtrados.slice(desde, desde + porPagina).map(filaTablaHtml).join("");
  paginas.classList.toggle("oculto", ultima === 0);
  paginasTexto.textContent = `${desde + 1}–${Math.min(desde + porPagina, total)} de ${total}`;
  btnPaginaAnterior.disabled = estado.pagina === 0;
  btnPaginaSiguiente.disabled = estado.pagina === ultima;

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
  const registro = estado.registrosDelMes.find((r) => r.id === id);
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
  render(); // con la lista a la vista ya se puede medir cuántas filas caben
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
  const registro = estado.registrosDelMes.find((r) => r.id === id);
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

    // Refleja el cambio en memoria sin recargar toda la lista, para no
    // perder la posición de paginación en la que estaba el inspector.
    const registro = estado.registrosDelMes.find((r) => r.id === estado.editandoId);
    if (registro) {
      Object.assign(registro, cambios, { editadoEn: { toDate: () => new Date() } });
    }
    // Recalcula la vista filtrada (máquina/turno/búsqueda) sin tocar
    // Firestore ni reiniciar la paginación en la que estaba el inspector.
    estado.registrosMes = registrosFiltrados();
    render();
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
  const registro = estado.registrosDelMes.find((r) => r.id === id);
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
    estado.registrosDelMes = estado.registrosDelMes.filter((r) => r.id !== id);
    estado.registrosMes = registrosFiltrados();
    if (estado.detalleId === id) cerrarDetalle();
    render();
    mostrarToast("Registro eliminado.", "exito");
  } catch (error) {
    console.error("Error al eliminar:", error);
    mostrarToast(`No se pudo eliminar. ${error.message || ""}`, "error");
  }
}
