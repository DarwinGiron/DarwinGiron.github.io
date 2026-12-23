// =========================================================
// transporte.js
// Controlador de verificacion-transporte (index.html e historial.html)
//
// El checklist (ZONAS/ZONA_CABINA) vive en transporte-datos.js, replicado
// del formato LOG-FO-101. Cada zona del furgón (paredes, puertas, techo,
// generales) se evalúa en dos vistas — Exterior e Interior — y el
// diagrama interactivo del furgón es solo una forma alterna de navegar a
// esas mismas secciones (no duplica datos: hace scroll + resalta la
// tarjeta correspondiente, igual que "volver al hallazgo" en SIG-FO-115).
// =========================================================

import { protegerPagina, cerrarSesion, esRolDeGestion, etiquetaRol } from "./auth.js";
import { db } from "./firebase-config.js";
import { eliminarConRegistro, listarUsuarios } from "./firestore.js";
import { crearLista, crearBuscador, crearNavegacion, sinTildes, fechaLista } from "./lista-paginada.js";
import {
  crearConsultaContenedores, contarContenedores, todosLosContenedores, cumpleContenedor,
} from "./consultas-historial.js";
import {
  collection,
  doc,
  getDoc,
  addDoc,
  updateDoc,
  serverTimestamp,
} from "/hub/js/firestore-medido.js";
import {
  fechaHoyISO,
  formatearFechaISOCorta,
  mostrarToast,
  escaparHtml,
  iniciales,
  formatearPlaca,
  ICONOS,
} from "./utils.js";
import { ZONAS, ZONA_CABINA, idItem } from "./transporte-datos.js";
import { montarVisor3DDetalle, limpiarVisor3DDetalle } from "./furgon-visor-detalle.js?v=20260911_01";
import { normalizarNombreProveedor, obtenerCatalogoProveedores } from "./proveedores-transporte.js";

const COLEC_REGISTROS = "verificaciones_transporte";
const ETIQUETA_VISTA = { externa: "Exterior", interna: "Interior" };

let usuarioActual = null;
let perfilActual = null;
let vistaActual = "externa";
let editandoId = null;
const respuestas = {}; // idItem(zonaId,modo,indice) -> { valor:'si'|'no'|null, observacion:'' }
const otros = {}; // `${zonaId}.${modo}` -> texto libre ("Otros: Describir")
const respuestasCabina = {}; // indice -> { valor, observacion }

/* ---------------------------------------------------------
   Elementos del DOM
   --------------------------------------------------------- */
const textoUsuario = document.getElementById("texto-usuario");
const avatarUsuario = document.getElementById("avatar-usuario");
const btnSalir = document.getElementById("btn-salir");
const linkAdminSuperior = document.getElementById("link-admin-superior");

const formTransporte = document.getElementById("form-transporte");
const campoFecha = document.getElementById("campo-fecha");
const contenedorZonas = document.getElementById("contenedor-zonas");
const contenedorCabina = document.getElementById("contenedor-cabina");
const diagramaFurgon = document.getElementById("diagrama-furgon");
const btnGuardar = document.getElementById("btn-guardar-transporte");

const vistaLista = document.getElementById("vista-lista");
const vistaDetalle = document.getElementById("vista-detalle");
const detalleContenido = document.getElementById("detalle-contenido-transporte");
const btnVolver = document.getElementById("btn-volver");

protegerPagina({}, async ({ user, perfil }) => {
  usuarioActual = user;
  perfilActual = perfil;

  const nombreVisible = perfil.nombre || user.email;
  if (textoUsuario) textoUsuario.textContent = `${nombreVisible} · ${etiquetaRol(perfil.rol)}`;
  if (avatarUsuario) avatarUsuario.textContent = iniciales(nombreVisible);

  if (!esRolDeGestion(perfil.rol) && linkAdminSuperior) {
    linkAdminSuperior.classList.add("oculto");
  }
  // Unificar proveedores cambia registros de todos: solo para gestión.
  if (esRolDeGestion(perfil.rol)) {
    document.getElementById("link-unificar-proveedores")?.classList.remove("oculto");
  }

  if (formTransporte) {
    campoFecha.value = fechaHoyISO();
    campoFecha.max = fechaHoyISO();
    renderZonas();
    renderCabina();
    actualizarDiagrama();
    actualizarVistaDiagrama();
    inicializarDiagrama();
    inicializarToggleVista();
    inicializarFormulario();

    const idEditar = new URLSearchParams(window.location.search).get("editar");
    if (idEditar) await cargarParaEditar(idEditar);
  }

  if (btnDescargarTransporte) {
    inicializarHistorial();
  }
});

if (btnSalir) {
  btnSalir.addEventListener("click", () => cerrarSesion());
}

/* ---------------------------------------------------------
   Render de las zonas (Exterior/Interior) y de Cabina
   --------------------------------------------------------- */

function renderZonas() {
  contenedorZonas.innerHTML = "";
  ZONAS.forEach((zona) => {
    const bloque = zona[vistaActual];
    const seccion = document.createElement("section");
    seccion.className = "tarjeta";
    seccion.dataset.zona = zona.id;

    const encabezado = document.createElement("div");
    encabezado.className = "flex-entre mb-2";
    encabezado.innerHTML = `
      <h2 class="tarjeta__titulo mb-0">${escaparHtml(zona.nombre)}</h2>
      <span class="badge badge-marino">${ETIQUETA_VISTA[vistaActual]}</span>
    `;
    seccion.appendChild(encabezado);

    const lista = document.createElement("div");
    lista.className = "editor-lista";
    bloque.items.forEach((texto, indice) => {
      lista.appendChild(renderFilaItem(zona.id, vistaActual, indice, texto));
    });
    seccion.appendChild(lista);

    if (bloque.otros) {
      const claveOtros = `${zona.id}.${vistaActual}`;
      const campo = document.createElement("div");
      campo.className = "campo mb-0 mt-3";
      campo.innerHTML = `
        <label>Otros (describir)</label>
        <textarea placeholder="Cualquier otra observación de esta zona (opcional)">${escaparHtml(otros[claveOtros] || "")}</textarea>
      `;
      campo.querySelector("textarea").addEventListener("input", (e) => {
        otros[claveOtros] = e.target.value;
      });
      seccion.appendChild(campo);
    }

    contenedorZonas.appendChild(seccion);
  });
}

function renderCabina() {
  contenedorCabina.innerHTML = "";
  ZONA_CABINA.items.forEach((texto, indice) => {
    contenedorCabina.appendChild(renderFilaItemCabina(indice, texto));
  });
}

function renderFilaItem(zonaId, modo, indice, texto) {
  const id = idItem(zonaId, modo, indice);
  const r = respuestas[id] || {};
  const fila = document.createElement("article");
  fila.className = "aspecto" + (r.valor === "si" ? " aspecto--respondido" : r.valor === "no" ? " aspecto--incumple" : "");
  fila.dataset.itemId = id;

  fila.innerHTML = `
    <p class="aspecto__texto">${escaparHtml(texto)}</p>
    <div class="calificacion" role="radiogroup" aria-label="${escaparHtml(texto)}">
      <button type="button" class="calificacion__opcion cumple ${r.valor === "si" ? "seleccionado" : ""}" data-valor="si">
        <span class="simbolo" aria-hidden="true">✓</span><span>Sí</span>
      </button>
      <button type="button" class="calificacion__opcion no_cumple ${r.valor === "no" ? "seleccionado" : ""}" data-valor="no">
        <span class="simbolo" aria-hidden="true">✗</span><span>No</span>
      </button>
    </div>
    <div class="aspecto__observacion ${r.valor === "no" ? "" : "oculto"}">
      <textarea placeholder="Describe el hallazgo (opcional)">${escaparHtml(r.observacion || "")}</textarea>
    </div>
  `;

  cablearFilaItem(fila, id, texto, (valor) => {
    respuestas[id] = respuestas[id] || {};
    respuestas[id].valor = valor;
  }, (obs) => {
    respuestas[id] = respuestas[id] || {};
    respuestas[id].observacion = obs;
  }, () => respuestas[id]);

  return fila;
}

function renderFilaItemCabina(indice, texto) {
  const r = respuestasCabina[indice] || {};
  const fila = document.createElement("article");
  fila.className = "aspecto" + (r.valor === "si" ? " aspecto--respondido" : r.valor === "no" ? " aspecto--incumple" : "");
  fila.dataset.itemId = "cabina." + indice;

  fila.innerHTML = `
    <p class="aspecto__texto">${escaparHtml(texto)}</p>
    <div class="calificacion" role="radiogroup" aria-label="${escaparHtml(texto)}">
      <button type="button" class="calificacion__opcion cumple ${r.valor === "si" ? "seleccionado" : ""}" data-valor="si">
        <span class="simbolo" aria-hidden="true">✓</span><span>Sí</span>
      </button>
      <button type="button" class="calificacion__opcion no_cumple ${r.valor === "no" ? "seleccionado" : ""}" data-valor="no">
        <span class="simbolo" aria-hidden="true">✗</span><span>No</span>
      </button>
    </div>
    <div class="aspecto__observacion ${r.valor === "no" ? "" : "oculto"}">
      <textarea placeholder="Describe el hallazgo (opcional)">${escaparHtml(r.observacion || "")}</textarea>
    </div>
  `;

  cablearFilaItem(fila, indice, texto, (valor) => {
    respuestasCabina[indice] = respuestasCabina[indice] || {};
    respuestasCabina[indice].valor = valor;
  }, (obs) => {
    respuestasCabina[indice] = respuestasCabina[indice] || {};
    respuestasCabina[indice].observacion = obs;
  }, () => respuestasCabina[indice]);

  return fila;
}

/** Cablea los botones Sí/No y el textarea de una fila de item, sin importar si es de zona o de cabina. */
function cablearFilaItem(fila, claveProgreso, texto, alElegir, alEscribirObs) {
  const opciones = fila.querySelectorAll(".calificacion__opcion");
  const bloqueObs = fila.querySelector(".aspecto__observacion");
  const textarea = bloqueObs.querySelector("textarea");

  opciones.forEach((opcion) => {
    opcion.addEventListener("click", () => {
      const actual = opcion.classList.contains("seleccionado");
      const valor = actual ? null : opcion.dataset.valor;

      opciones.forEach((o) => o.classList.remove("seleccionado"));
      fila.classList.remove("aspecto--respondido", "aspecto--incumple");
      if (valor) {
        opcion.classList.add("seleccionado");
        fila.classList.add(valor === "si" ? "aspecto--respondido" : "aspecto--incumple");
      }

      alElegir(valor);

      const mostrar = valor === "no";
      bloqueObs.classList.toggle("oculto", !mostrar);
      if (mostrar) textarea.focus({ preventScroll: true });

      actualizarDiagrama();
    });
  });

  textarea.addEventListener("input", (e) => alEscribirObs(e.target.value));
}

/* ---------------------------------------------------------
   Toggle Exterior / Interior — con transición (reutiliza el mismo
   fundido+deslizamiento que usa el recorrido de SIG-FO-115).
   --------------------------------------------------------- */
function inicializarToggleVista() {
  document.querySelectorAll('input[name="vista-transporte"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      if (!radio.checked || radio.value === vistaActual) return;
      cambiarVista(radio.value);
    });
  });
}

function cambiarVista(nuevaVista) {
  contenedorZonas.classList.add("contenido-recorrido");
  contenedorZonas.style.opacity = "0";
  contenedorZonas.style.transform = "translateX(10px)";
  setTimeout(() => {
    vistaActual = nuevaVista;
    renderZonas();
    actualizarDiagrama();
    actualizarVistaDiagrama();
    contenedorZonas.style.transform = "translateX(-10px)";
    requestAnimationFrame(() => requestAnimationFrame(() => {
      contenedorZonas.style.opacity = "1";
      contenedorZonas.style.transform = "translateX(0)";
    }));
  }, 180);
}

/** Abre/cierra las puertas dibujadas del furgón según la vista activa, y
 * actualiza el texto de ayuda debajo del diagrama. */
function actualizarVistaDiagrama() {
  if (!diagramaFurgon) return;
  diagramaFurgon.dataset.vista = vistaActual;
  const nota = document.getElementById("furgon-nota-vista");
  if (nota) {
    nota.textContent = vistaActual === "interna"
      ? "Puertas abiertas — vista interior."
      : "Puertas cerradas — vista exterior.";
  }
}

/* ---------------------------------------------------------
   Diagrama interactivo del furgón
   --------------------------------------------------------- */
function inicializarDiagrama() {
  if (!diagramaFurgon) return;
  diagramaFurgon.querySelectorAll(".furgon-zona").forEach((grupo) => {
    grupo.addEventListener("click", () => irAZona(grupo.dataset.zona));
    grupo.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        irAZona(grupo.dataset.zona);
      }
    });
  });
}

function irAZona(mapaId) {
  const destino = mapaId === "cabina"
    ? document.getElementById("seccion-cabina")
    : contenedorZonas.querySelector(`[data-zona="${zonaIdDeMapaId(mapaId)}"]`);
  if (!destino) return;

  destino.scrollIntoView({ behavior: "smooth", block: "center" });
  destino.classList.remove("zona-transporte--resaltada");
  // Forzar reflow para poder re-disparar la animación aunque ya se haya usado antes.
  void destino.offsetWidth;
  destino.classList.add("zona-transporte--resaltada");

  // Pulso breve también sobre la zona tocada en el propio diagrama, para
  // que quede claro "esto es lo que tocaste, aquí es a donde te llevó".
  const grupoDiagrama = diagramaFurgon?.querySelector(`[data-zona="${mapaId}"]`);
  if (grupoDiagrama) {
    grupoDiagrama.classList.add("furgon-zona--activa");
    setTimeout(() => grupoDiagrama.classList.remove("furgon-zona--activa"), 1200);
  }
}

function zonaIdDeMapaId(mapaId) {
  const zona = ZONAS.find((z) => z.mapaId === mapaId);
  return zona ? zona.id : null;
}

/** Progreso por zona (para la vista activa) + cabina, pintado en el diagrama. */
function actualizarDiagrama() {
  if (!diagramaFurgon) return;

  ZONAS.forEach((zona) => {
    const bloque = zona[vistaActual];
    let respondidos = 0;
    bloque.items.forEach((_texto, indice) => {
      if (respuestas[idItem(zona.id, vistaActual, indice)]?.valor) respondidos++;
    });
    pintarZonaDiagrama(zona.mapaId, respondidos, bloque.items.length);
  });

  let respondidosCabina = 0;
  ZONA_CABINA.items.forEach((_texto, indice) => {
    if (respuestasCabina[indice]?.valor) respondidosCabina++;
  });
  pintarZonaDiagrama("cabina", respondidosCabina, ZONA_CABINA.items.length);
}

function pintarZonaDiagrama(mapaId, respondidos, total) {
  const grupo = diagramaFurgon.querySelector(`[data-zona="${mapaId}"]`);
  if (!grupo) return;
  const estado = respondidos === 0 ? "vacio" : respondidos === total ? "completo" : "parcial";
  grupo.dataset.estado = estado;
}

/* ---------------------------------------------------------
   Cargar un registro existente para edición (?editar=<id>)
   --------------------------------------------------------- */
async function cargarParaEditar(id) {
  try {
    const snap = await getDoc(doc(db, COLEC_REGISTROS, id));
    if (!snap.exists()) {
      mostrarToast("El registro que intentas editar no existe.", "error");
      return;
    }
    const data = snap.data();
    editandoId = id;

    document.getElementById("campo-transporte").value = data.transporte || "";
    document.getElementById("campo-equipo").value = data.numeroEquipo || "";
    document.getElementById("campo-marchamo").value = data.numeroMarchamo || "";
    document.getElementById("campo-piloto").value = data.nombrePiloto || "";
    document.getElementById("campo-placa").value = data.placaCamion || "";
    document.getElementById("campo-tc").value = data.tc || "";
    document.getElementById("campo-orden").value = data.ordenProduccion || "";
    document.getElementById("campo-cliente").value = data.cliente || "";
    document.getElementById("campo-picking").value = data.numeroPicking || "";
    campoFecha.value = data.fecha || fechaHoyISO();
    document.getElementById("campo-resultado").value = data.resultado || "";
    document.getElementById("campo-inspector-inocuidad").value = data.inspectorInocuidad || "";
    document.getElementById("campo-observaciones-generales").value = data.observacionesGenerales || "";

    Object.entries(data.respuestasPorZona || {}).forEach(([zonaId, z]) => {
      ["externa", "interna"].forEach((modo) => {
        (z[modo] || []).forEach((r, indice) => {
          respuestas[idItem(zonaId, modo, indice)] = { valor: r.valor, observacion: r.observacion || "" };
        });
        if (z[modo + "Otros"]) otros[`${zonaId}.${modo}`] = z[modo + "Otros"];
      });
    });
    (data.respuestasCabina || []).forEach((r, indice) => {
      respuestasCabina[indice] = { valor: r.valor, observacion: r.observacion || "" };
    });

    renderZonas();
    renderCabina();
    actualizarDiagrama();

    const titulo = document.querySelector(".app-header__titulos .titulo");
    if (titulo) titulo.textContent = "Editar Verificación de Transporte";
    btnGuardar.textContent = "Guardar cambios";

    mostrarToast("Editando verificación existente.", "info");
  } catch (err) {
    console.error("Error al cargar verificación para editar:", err);
    mostrarToast("No se pudo cargar el registro para editar.", "error");
  }
}

/* ---------------------------------------------------------
   Envío del formulario
   --------------------------------------------------------- */
function inicializarFormulario() {
  formTransporte.addEventListener("submit", async (e) => {
    e.preventDefault();

    const transporte = document.getElementById("campo-transporte").value.trim();
    const nombrePiloto = document.getElementById("campo-piloto").value.trim();
    const tc = document.getElementById("campo-tc").value.trim();
    const placaCamion = document.getElementById("campo-placa").value.trim();
    const fecha = campoFecha.value;
    const resultado = document.getElementById("campo-resultado").value;
    const observacionesGenerales = document.getElementById("campo-observaciones-generales").value.trim();

    if (!transporte || !nombrePiloto || !tc || !placaCamion || !fecha || !resultado) {
      mostrarToast("Completa los campos obligatorios: empresa, piloto, TC, placa, fecha y resultado.", "error");
      return;
    }

    // La validación de "todo respondido" recorre el ESTADO (respuestas/respuestasCabina),
    // no el DOM: solo una vista (Exterior o Interior) está renderizada a la vez, pero
    // ambas deben quedar completas antes de poder guardar.
    let faltantes = 0;
    const respuestasPorZona = {};
    ZONAS.forEach((zona) => {
      respuestasPorZona[zona.id] = { nombre: zona.nombre, externa: [], interna: [] };
      ["externa", "interna"].forEach((modo) => {
        zona[modo].items.forEach((texto, indice) => {
          const r = respuestas[idItem(zona.id, modo, indice)];
          if (!r || !r.valor) { faltantes++; return; }
          respuestasPorZona[zona.id][modo].push({
            texto,
            valor: r.valor,
            observacion: r.observacion || "",
          });
        });
        if (zona[modo].otros) {
          respuestasPorZona[zona.id][modo + "Otros"] = otros[`${zona.id}.${modo}`] || "";
        }
      });
    });

    const respuestasCabinaFinal = [];
    ZONA_CABINA.items.forEach((texto, indice) => {
      const r = respuestasCabina[indice];
      if (!r || !r.valor) { faltantes++; return; }
      respuestasCabinaFinal.push({ texto, valor: r.valor, observacion: r.observacion || "" });
    });

    if (faltantes > 0) {
      mostrarToast(`Faltan ${faltantes} puntos por responder (revisa Exterior e Interior).`, "error");
      return;
    }

    let si = 0, total = 0;
    Object.values(respuestasPorZona).forEach((z) => {
      ["externa", "interna"].forEach((modo) => {
        z[modo].forEach((r) => { total++; if (r.valor === "si") si++; });
      });
    });
    respuestasCabinaFinal.forEach((r) => { total++; if (r.valor === "si") si++; });
    const porcentajeCumplimiento = total > 0 ? Math.round((si / total) * 100) : 0;

    btnGuardar.disabled = true;
    btnGuardar.textContent = "Guardando...";

    const datos = {
      transporte,
      nombrePiloto,
      tc,
      placaCamion,
      fecha,
      numeroEquipo: document.getElementById("campo-equipo").value.trim(),
      numeroMarchamo: document.getElementById("campo-marchamo").value.trim(),
      ordenProduccion: document.getElementById("campo-orden").value.trim(),
      cliente: document.getElementById("campo-cliente").value.trim(),
      numeroPicking: document.getElementById("campo-picking").value.trim(),
      respuestasPorZona,
      respuestasCabina: respuestasCabinaFinal,
      resultado,
      inspectorInocuidad: document.getElementById("campo-inspector-inocuidad").value.trim(),
      observacionesGenerales,
      cumplimientoPorcentaje: porcentajeCumplimiento,
      cumplidos: si,
      total,
    };

    try {
      if (editandoId) {
        await updateDoc(doc(db, COLEC_REGISTROS, editandoId), {
          ...datos,
          editadoPor: usuarioActual.uid,
          editadoEn: serverTimestamp(),
        });
        mostrarToast("Verificación de transporte actualizada.", "exito");
        setTimeout(() => { window.location.href = `/hub/verificacion-transporte/historial.html?ver=${editandoId}`; }, 1000);
      } else {
        await addDoc(collection(db, COLEC_REGISTROS), {
          ...datos,
          inspectorUid: usuarioActual.uid,
          inspectorNombre: perfilActual.nombre || usuarioActual.email,
          fechaCreacion: serverTimestamp(),
        });
        mostrarToast("Verificación de transporte guardada exitosamente.", "exito");
        setTimeout(() => { window.location.href = "/hub/verificacion-transporte/historial.html"; }, 1000);
      }
    } catch (err) {
      console.error("Error al guardar verificación de transporte:", err);
      mostrarToast("No se pudo guardar la verificación. Intenta de nuevo.", "error");
      btnGuardar.disabled = false;
      btnGuardar.textContent = editandoId ? "Guardar cambios" : "Guardar Verificación";
    }
  });
}

/* ---------------------------------------------------------
   Historial, validación de liberación y exportación
   --------------------------------------------------------- */
const filtroFechaDesde = document.getElementById("filtro-fecha-desde");
const filtroFechaHasta = document.getElementById("filtro-fecha-hasta");
const btnDescargarTransporte = document.getElementById("btn-descargar-transporte");

function fechaHoyISOTransporte() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function primerDiaMesISOTransporte() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

/**
 * Determina si el contenedor fue aprobado o no según lo guardado directamente en la base de datos.
 * No recalcula en tiempo real: lee el estado explícito registrado (aprobado / resultado / estado).
 */
function esContenedorAprobado(data) {
  if (!data) return false;
  // 1. Campo booleano directo guardado en base de datos
  if (typeof data.aprobado === "boolean") {
    return data.aprobado;
  }
  // 2. Campo resultado guardado en base de datos
  if (data.resultado) {
    const res = String(data.resultado).toLowerCase().trim();
    if (res === "aprobado" || res === "aprobada") return true;
    if (res === "rechazado" || res === "rechazada" || res === "no_pasa" || res === "no pasa" || res === "fallido") return false;
  }
  // 3. Campo estado guardado en base de datos
  if (data.estado) {
    const est = String(data.estado).toLowerCase().trim();
    if (est === "aprobado" || est === "aprobada") return true;
    if (est === "rechazado" || est === "rechazada") return false;
  }
  // 4. Compatibilidad con registros legados que solo guardaban cumplimientoPorcentaje
  if (typeof data.calificacion === "number") {
    return data.calificacion === 100;
  }
  if (typeof data.cumplimientoPorcentaje === "number") {
    return data.cumplimientoPorcentaje === 100;
  }
  return false;
}

let lista = null;
let navegacion = null;
let buscador = null;
let busqueda = null; // opción elegida: {prefijo} (todas las fechas), {transporte} o {inspectorUid}
let conteoPendiente = null;
let nombresTransporte = [];
let inspectores = new Map(); // uid -> nombre
const consultaContenedores = crearConsultaContenedores(esContenedorAprobado);

const rangoFechas = () => ({
  desde: filtroFechaDesde.value || primerDiaMesISOTransporte(),
  hasta: filtroFechaHasta.value || fechaHoyISOTransporte(),
});

function filtrosContenedores() {
  if (busqueda?.prefijo) return { prefijo: busqueda.prefijo };
  const { desde, hasta } = rangoFechas();
  return {
    desde: new Date(`${desde}T00:00:00`),
    hasta: new Date(`${hasta}T23:59:59.999`),
    transporte: busqueda?.transporte,
    inspectorUid: busqueda?.inspectorUid,
    aprobado: lista.segmento ? lista.segmento === "si" : undefined,
  };
}

const porcentajeDe = (r) => r.cumplimientoPorcentaje ?? (esContenedorAprobado(r) ? 100 : 0);
const transporteDe = (r) => normalizarNombreProveedor(r.transporte) || "—";

function selloContenedor(r) {
  const aprobado = esContenedorAprobado(r);
  return `<span class="hist__sello ${aprobado ? "" : "hist__sello--no"}">${aprobado ? ICONOS.check : ICONOS.cruz}${aprobado ? "Aprobado" : `Rechazado ${porcentajeDe(r)}%`}</span>`;
}

function limpiarFechas() {
  filtroFechaDesde.value = primerDiaMesISOTransporte();
  filtroFechaHasta.value = fechaHoyISOTransporte();
}

function aplicarBusqueda(opcion) {
  busqueda = opcion;
  // Por placa, piloto, orden o cliente se busca en todas las fechas.
  const enTodo = Boolean(busqueda?.prefijo);
  filtroFechaDesde.disabled = filtroFechaHasta.disabled = enTodo;
  if (enTodo) lista.segmento = "";
  lista.ocultarSegmentos(enTodo);
}

/** Opciones para lo escrito. Enter toma la primera. */
function opcionesDeBusqueda(texto) {
  const clave = sinTildes(texto);
  const mayusculas = texto.toUpperCase();
  const empiezaCon = (etiqueta, campo, valor, recientes) => ({ etiqueta, texto: valor, prefijo: { campo, texto: valor, recientes } });
  lista.registros.forEach((r) => { if (r.inspectorUid) inspectores.set(r.inspectorUid, r.inspectorNombre || inspectores.get(r.inspectorUid)); });
  const opciones = [
    ...nombresTransporte.filter((n) => sinTildes(n).includes(clave)).slice(0, 4)
      .map((n) => ({ etiqueta: "Transporte", texto: n, transporte: n })),
    ...[...inspectores].filter(([, n]) => sinTildes(n).includes(clave)).slice(0, 4)
      .map(([uid, n]) => ({ etiqueta: "Inspector", texto: n, inspectorUid: uid })),
  ];
  if (/\d/.test(texto)) {
    opciones.push(empiezaCon("Placa que empieza con, en todas las fechas", "placaCamion", formatearPlaca(texto), true));
    if (/^\d+$/.test(texto)) opciones.push(empiezaCon("Orden que empieza con, en todas las fechas", "ordenProduccion", texto));
  } else {
    opciones.push(empiezaCon("Piloto que empieza con, en todas las fechas", "nombrePiloto", mayusculas, true));
    opciones.push(empiezaCon("Cliente que empieza con, en todas las fechas", "cliente", mayusculas));
  }
  return opciones;
}

async function inicializarHistorial() {
  limpiarFechas();
  filtroFechaDesde.max = fechaHoyISOTransporte();

  lista = crearLista({
    raiz: document.querySelector(".hist"),
    async traer(cantidad, cursor) {
      const f = filtrosContenedores();
      // Los registros viejos no tienen el campo "aprobado" y una consulta por
      // ese campo los dejaría fuera: si el rango tiene alguno, se filtra aquí.
      if (f.aprobado !== undefined && (await conteoPendiente)?.sinCampo) return consultaContenedores.completa(f);
      return consultaContenedores.pagina(f, cantidad, cursor);
    },
    contar() {
      conteoPendiente = contarContenedores(filtrosContenedores()).catch(() => null);
      return conteoPendiente;
    },
    hayFiltros: () => Boolean(busqueda) || filtroFechaDesde.value !== primerDiaMesISOTransporte() || filtroFechaHasta.value !== fechaHoyISOTransporte(),
    titulo(total) {
      const cifra = total === null ? "Liberaciones" : `${total} ${total === 1 ? "liberación" : "liberaciones"}`;
      return cifra + (busqueda?.prefijo ? " en todas las fechas" : "");
    },
    vacio: () => (busqueda?.prefijo ? "No se encontró ninguna liberación con esa búsqueda." : "No hay liberaciones con estos filtros."),
    claseFila: (r) => (esContenedorAprobado(r) ? "" : "hist__tr--no"),
    filaTabla: (r) => `
      <td>${fechaLista(r.fecha)}</td>
      <td><strong>${escaparHtml(r.placaCamion || "—")}</strong></td>
      <td>${escaparHtml(transporteDe(r))}</td>
      <td>${escaparHtml(r.nombrePiloto || "—")}</td>
      <td>${escaparHtml(r.inspectorNombre || "—")}</td>
      <td>${selloContenedor(r)}</td>
      <td><button type="button" class="hist__ver" data-accion="ver" aria-label="Ver liberación de la placa ${escaparHtml(r.placaCamion || "sin placa")}">›</button></td>`,
    filaMovil: (r) => `
      <span class="hist__fila-texto">
        <span class="hist__fila-titulo"><strong>${escaparHtml(r.placaCamion || "—")}</strong> · ${escaparHtml(transporteDe(r))}</span>
        <span class="hist__fila-cliente">${escaparHtml(r.nombrePiloto || "—")}</span>
        <span class="hist__fila-meta">${fechaLista(r.fecha)} · ${escaparHtml(r.inspectorNombre || "—")}</span>
      </span>${selloContenedor(r)}`,
    abrir: (r) => navegacion.abrir(r.id),
  });

  navegacion = crearNavegacion({
    pagina: "historial.html",
    mostrarDetalle: verDetalle,
    mostrarLista() {
      limpiarVisor3DDetalle();
      vistaDetalle.classList.add("oculto");
      vistaLista.classList.remove("oculto");
      return lista.mostrar();
    },
  });

  buscador = crearBuscador({
    campo: document.getElementById("filtro-busqueda-transporte"),
    lista: document.getElementById("sugerencias"),
    // Listas pequeñas, leídas la primera vez que se busca (no al abrir).
    preparar: () => Promise.all([
      obtenerCatalogoProveedores().then((c) => { nombresTransporte = c.lista; }),
      esRolDeGestion(perfilActual.rol)
        ? listarUsuarios().then((us) => us.forEach((u) => inspectores.set(u.uid, u.nombre || u.email || u.uid)))
        : null,
    ]),
    opciones: opcionesDeBusqueda,
    alElegir(opcion) {
      aplicarBusqueda(opcion);
      lista.consultar();
    },
  });

  [filtroFechaDesde, filtroFechaHasta].forEach((campo) =>
    campo.addEventListener("change", () => lista.consultarPronto())
  );
  document.getElementById("btn-limpiar-filtros").addEventListener("click", () => {
    limpiarFechas();
    buscador.limpiar();
    aplicarBusqueda(null);
    lista.segmento = "";
    lista.consultar();
  });
  btnVolver.addEventListener("click", () => navegacion.volver());
  btnDescargarTransporte.addEventListener("click", async () => {
    btnDescargarTransporte.disabled = true;
    btnDescargarTransporte.textContent = "Preparando…";
    try {
      await descargarRegistrosExcel();
    } catch (err) {
      console.error("Error al descargar el Excel:", err);
      mostrarToast("No se pudo preparar el Excel. Intenta de nuevo.", "error");
    } finally {
      btnDescargarTransporte.disabled = false;
      btnDescargarTransporte.textContent = "Excel";
    }
  });

  await navegacion.segunUrl();
}

async function verDetalle(docId) {
  limpiarVisor3DDetalle();
  vistaLista.classList.add("oculto");
  vistaDetalle.classList.remove("oculto");
  detalleContenido.innerHTML = '<p class="texto-suave texto-sm">Cargando liberación…</p>';

  try {
    // Si se abrió desde la lista, ya está leído.
    let data = lista.buscar(docId);
    if (!data) {
      const snap = await getDoc(doc(db, COLEC_REGISTROS, docId));
      if (navegacion.idEnUrl() !== docId) return;
      if (!snap.exists()) {
        mostrarToast("El registro solicitado no existe.", "error");
        detalleContenido.innerHTML = '<p class="texto-suave texto-sm">La liberación no existe o fue eliminada.</p>';
        return;
      }
      data = snap.data();
    }

    const aprobado = esContenedorAprobado(data);
    const pct = data.cumplimientoPorcentaje ?? (aprobado ? 100 : 0);

    const bannerHtml = aprobado
      ? `<div class="banner-aprobado">
          <svg style="width:24px;height:24px;flex:none;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
          <div>
            <div style="font-size: 16px;">CONTENEDOR APROBADO PARA CIRCULACIÓN</div>
            <div style="font-size: 13px; font-weight: normal; opacity: 0.9;">Cumple satisfactoriamente con todos los requisitos de inspección (100% cumplimiento).</div>
          </div>
        </div>`
      : `<div class="banner-rechazado">
          <svg style="width:24px;height:24px;flex:none;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
          <div>
            <div style="font-size: 16px;">CONTENEDOR RECHAZADO / NO LIBERADO</div>
            <div style="font-size: 13px; font-weight: normal; opacity: 0.9;">No cumple con los criterios de inocuidad o hermeticidad requeridos (${pct}% cumplimiento). Unidad no autorizada.</div>
          </div>
        </div>`;

    const ficha = (etiqueta, valor) => `
      <div class="ficha">
        <div class="ficha__etiqueta">${escaparHtml(etiqueta)}</div>
        <div class="ficha__valor" style="font-size: var(--txt-md);">${escaparHtml(valor || "—")}</div>
      </div>`;

    const filaRespuesta = (r) => `
      <div class="editor-item">
        <div class="flex-entre">
          <div>
            ${escaparHtml(r.texto)}
            ${r.observacion ? `<div class="texto-suave texto-xs mt-1">Obs: ${escaparHtml(r.observacion)}</div>` : ""}
          </div>
          <div>
            ${r.valor === "si"
              ? '<span class="badge-aprobado">✓ Sí</span>'
              : '<span class="badge-rechazado">✗ No</span>'}
          </div>
        </div>
      </div>`;

    const bloqueZona = (zonaId, z) => `
      <section class="tarjeta mb-3">
        <h3 class="tarjeta__titulo" style="font-size: var(--txt-md);">${escaparHtml(z.nombre)}</h3>
        <p class="texto-suave texto-xs" style="font-weight:700; margin: 0 0 var(--e2);">Exterior</p>
        <div class="editor-lista mb-2">${(z.externa || []).map(filaRespuesta).join("")}</div>
        ${z.externaOtros ? `<p class="texto-sm"><strong>Otros:</strong> ${escaparHtml(z.externaOtros)}</p>` : ""}
        <p class="texto-suave texto-xs" style="font-weight:700; margin: var(--e2) 0;">Interior</p>
        <div class="editor-lista">${(z.interna || []).map(filaRespuesta).join("")}</div>
        ${z.internaOtros ? `<p class="texto-sm"><strong>Otros:</strong> ${escaparHtml(z.internaOtros)}</p>` : ""}
      </section>`;

    detalleContenido.innerHTML = `
      ${bannerHtml}

      <section class="tarjeta">
        <div class="flex-entre mb-2">
          <h2 class="tarjeta__titulo mb-0">Liberación de Unidad de Transporte</h2>
          <span class="${aprobado ? "badge-aprobado" : "badge-rechazado"}" style="font-size: var(--txt-md);">
            ${aprobado ? "✓ APROBADO" : "✕ RECHAZADO"} · ${pct}%
          </span>
        </div>

        <div class="fichas mb-3" style="grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));">
          ${ficha("Empresa / Transporte", normalizarNombreProveedor(data.transporte))}
          ${ficha("Nombre de Piloto", data.nombrePiloto)}
          ${ficha("Placa", data.placaCamion)}
          ${ficha("Tarjeta Circulación (TC)", data.tc)}
          ${ficha("Fecha Inspección", formatearFechaISOCorta(data.fecha))}
          ${ficha("Inspector", data.inspectorNombre)}
          ${data.numeroEquipo ? ficha("# Equipo", data.numeroEquipo) : ""}
          ${data.numeroMarchamo ? ficha("# Marchamo", data.numeroMarchamo) : ""}
          ${data.ordenProduccion ? ficha("Orden de Producción", data.ordenProduccion) : ""}
          ${data.cliente ? ficha("Cliente", data.cliente) : ""}
          ${data.numeroPicking ? ficha("No. de Picking", data.numeroPicking) : ""}
          ${data.inspectorInocuidad ? ficha("Inspector de Inocuidad", data.inspectorInocuidad) : ""}
        </div>
      </section>

      <!-- Visor 3D Estático Integrado: Resumen visual de inspección y desviaciones -->
      <div id="contenedor-visor-3d-detalle"></div>

      <section class="tarjeta mb-4">
        <h2 class="tarjeta__titulo">Cabina, Camión y Piloto</h2>
        <div class="editor-lista">
          ${(data.respuestasCabina || []).map(filaRespuesta).join("")}
        </div>
      </section>

      ${Object.entries(data.respuestasPorZona || {}).map(([zonaId, z]) => bloqueZona(zonaId, z)).join("")}

      ${data.observacionesGenerales ? `
        <section class="tarjeta mb-4">
          <h2 class="tarjeta__titulo">Comentarios Adicionales</h2>
          <p class="mb-0">${escaparHtml(data.observacionesGenerales)}</p>
        </section>
      ` : ""}

      <div class="grupo-botones" id="detalle-acciones-transporte"></div>
    `;

    // Montar el resumen visual 3D interactivo con las desviaciones remarcadas en rojo
    await montarVisor3DDetalle(document.getElementById("contenedor-visor-3d-detalle"), data);

    const puedeGestionar = esRolDeGestion(perfilActual.rol) || data.inspectorUid === usuarioActual.uid;
    const accionesEl = document.getElementById("detalle-acciones-transporte");
    accionesEl.innerHTML = `
      ${esRolDeGestion(perfilActual.rol) ? `<button type="button" class="btn btn-peligro btn-ancho-auto" id="btn-eliminar-transporte">Eliminar registro</button>` : ""}
    `;

    const btnEliminar = document.getElementById("btn-eliminar-transporte");
    if (btnEliminar) {
      btnEliminar.addEventListener("click", () => eliminarVerificacion(docId, data));
    }
  } catch (err) {
    console.error("Error al obtener detalle de liberación de contenedor:", err);
    mostrarToast("No se pudo cargar el detalle.", "error");
  }
}

async function eliminarVerificacion(docId, data) {
  const confirmado = confirm(
    `¿Eliminar la liberación de la placa "${data.placaCamion || "—"}"? Esta acción no se puede deshacer.`
  );
  if (!confirmado) return;

  try {
    await eliminarConRegistro(COLEC_REGISTROS, docId, "Verificación de transporte");
    mostrarToast("Registro de liberación eliminado.", "exito");
    consultaContenedores.olvidar();
    lista.quitar(docId);
    navegacion.volver();
  } catch (err) {
    console.error("Error al eliminar registro:", err);
    mostrarToast("No se pudo eliminar el registro.", "error");
  }
}

/**
 * Descarga los registros en formato Excel nativo (.xlsx) con 2 páginas:
 * Hoja 1: "Detalle Liberaciones" (todos los datos de las liberaciones del período)
 * Hoja 2: "Indicadores y Métricas" (% cumplimiento del mes, % acumulado hasta el mes en curso, y métricas por proveedor unificado)
 */
async function descargarRegistrosExcel() {
  // Una sola consulta: todo el año hasta la fecha final (lo pide la hoja de
  // indicadores), y de ahí se separa lo del período y los filtros elegidos.
  const { desde, hasta } = rangoFechas();
  const filtros = filtrosContenedores();
  let registros, registrosAnuales;
  if (filtros.prefijo) {
    registros = registrosAnuales = (await consultaContenedores.completa(filtros)).registros;
  } else {
    const primerDiaAnio = `${hasta.slice(0, 4)}-01-01`;
    const inicio = desde < primerDiaAnio ? desde : primerDiaAnio;
    const todos = await todosLosContenedores({ desde: new Date(`${inicio}T00:00:00`), hasta: filtros.hasta });
    registros = todos.filter((r) => r.fechaCreacion.toDate() >= filtros.desde && cumpleContenedor(r, filtros, esContenedorAprobado));
    registrosAnuales = desde > primerDiaAnio ? todos : registros;
  }
  if (!registros.length) {
    mostrarToast("No hay registros con estos filtros para descargar.", "error");
    return;
  }

  // Asegurar catálogo de proveedores cargado para unificación de mayúsculas/minúsculas
  const catalogo = await obtenerCatalogoProveedores();

  // Asegurar que XLSX esté disponible (si no, cargar dinámicamente)
  if (typeof window.XLSX === "undefined") {
    try {
      await new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
        s.onload = resolve;
        s.onerror = reject;
        document.head.appendChild(s);
      });
    } catch (e) {
      console.error("No se pudo cargar la librería XLSX:", e);
      mostrarToast("No se pudo cargar el exportador de Excel.", "error");
      return;
    }
  }

  const periodo = filtros.prefijo ? `Búsqueda "${busqueda.texto}", todas las fechas` : `${desde} al ${hasta}`;

  // -------------------------------------------------------------
  // HOJA 1: Detalle de Liberaciones
  // -------------------------------------------------------------
  const filasDetalle = registros.map((r) => {
    const aprobado = esContenedorAprobado(r);
    const pct = r.calificacion ?? r.cumplimientoPorcentaje ?? (aprobado ? 100 : 0);
    const transporteNormalizado = normalizarNombreProveedor(r.transporte || "", catalogo);
    const mes = r.fecha ? r.fecha.slice(0, 7) : "";

    return {
      "Fecha": r.fecha || "",
      "Mes (Año-Mes)": mes,
      "Empresa / Transporte": transporteNormalizado,
      "Placa": r.placaCamion || "",
      "Piloto": r.nombrePiloto || "",
      "Tarjeta Circulación (TC)": r.tc || "",
      "Estado de Liberación": aprobado ? "APROBADO" : "RECHAZADO",
      "Calificación (%)": pct,
      "Puntos Cumplidos": r.cumplidos ?? (aprobado ? (r.total || 34) : "-"),
      "Total Puntos": r.total ?? 34,
      "Inspector Responsable": r.inspectorNombre || "",
      "ID Registro": r.id || "",
    };
  });

  const hoja1 = window.XLSX.utils.json_to_sheet(filasDetalle);
  hoja1["!cols"] = [
    { wch: 14 }, // Fecha
    { wch: 16 }, // Mes
    { wch: 28 }, // Empresa / Transporte
    { wch: 14 }, // Placa
    { wch: 28 }, // Piloto
    { wch: 24 }, // Tarjeta Circulación (TC)
    { wch: 22 }, // Estado de Liberación
    { wch: 16 }, // Calificación (%)
    { wch: 18 }, // Puntos Cumplidos
    { wch: 14 }, // Total Puntos
    { wch: 26 }, // Inspector Responsable
    { wch: 28 }, // ID Registro
  ];

  // -------------------------------------------------------------
  // HOJA 2: Indicadores y Métricas
  // - % de cumplimiento del mes
  // - Porcentaje acumulado hasta el mes en curso
  // - Desglose por empresa/proveedor unificado
  // -------------------------------------------------------------

  // Agrupación mensual
  const nombresMeses = [
    "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
    "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"
  ];

  const mesesMap = new Map(); // "YYYY-MM" -> { total, aprobados, rechazados, califSuma }

  registrosAnuales.forEach((r) => {
    const fecha = r.fecha || "";
    const mesClave = fecha.length >= 7 ? fecha.slice(0, 7) : "Sin fecha";
    if (!mesesMap.has(mesClave)) {
      mesesMap.set(mesClave, { total: 0, aprobados: 0, rechazados: 0, califSuma: 0 });
    }
    const m = mesesMap.get(mesClave);
    m.total++;
    const aprobado = esContenedorAprobado(r);
    if (aprobado) m.aprobados++;
    else m.rechazados++;
    m.califSuma += Number(r.calificacion ?? r.cumplimientoPorcentaje ?? (aprobado ? 100 : 0));
  });

  // Ordenar meses cronológicamente
  const mesesOrdenados = Array.from(mesesMap.keys()).sort();

  // Calcular acumulados año
  let acumInspecciones = 0;
  let acumAprobadas = 0;
  let acumRechazadas = 0;

  const filasMesesAOA = [];
  mesesOrdenados.forEach((mClave) => {
    const data = mesesMap.get(mClave);
    acumInspecciones += data.total;
    acumAprobadas += data.aprobados;
    acumRechazadas += data.rechazados;

    const pctMes = data.total > 0 ? (data.aprobados / data.total) * 100 : 0;
    const pctAcum = acumInspecciones > 0 ? (acumAprobadas / acumInspecciones) * 100 : 0;

    let etiquetaMes = mClave;
    if (mClave.includes("-")) {
      const [yy, mm] = mClave.split("-");
      const numMes = parseInt(mm, 10);
      if (!isNaN(numMes) && numMes >= 1 && numMes <= 12) {
        etiquetaMes = `${nombresMeses[numMes - 1]} ${yy}`;
      }
    }

    filasMesesAOA.push([
      etiquetaMes,
      data.total,
      data.aprobados,
      data.rechazados,
      `${pctMes.toFixed(1)}%`,
      acumInspecciones,
      acumAprobadas,
      `${pctAcum.toFixed(1)}%`,
    ]);
  });

  // Agrupación por Empresa / Transporte unificado (evitando duplicados de mayúsculas/minúsculas)
  const proveedoresMap = new Map(); // canonicalName -> { total, aprobados, rechazados, califSuma }
  registros.forEach((r) => {
    const canonical = normalizarNombreProveedor(r.transporte || "SIN ASIGNAR", catalogo);
    if (!proveedoresMap.has(canonical)) {
      proveedoresMap.set(canonical, { total: 0, aprobados: 0, rechazados: 0, califSuma: 0 });
    }
    const p = proveedoresMap.get(canonical);
    p.total++;
    const aprobado = esContenedorAprobado(r);
    if (aprobado) p.aprobados++;
    else p.rechazados++;
    p.califSuma += Number(r.calificacion ?? r.cumplimientoPorcentaje ?? (aprobado ? 100 : 0));
  });

  const proveedoresOrdenados = Array.from(proveedoresMap.entries())
    .sort((a, b) => b[1].total - a[1].total);

  const filasProveedoresAOA = proveedoresOrdenados.map(([empresa, stats]) => {
    const pctCumplimiento = stats.total > 0 ? (stats.aprobados / stats.total) * 100 : 0;
    const promCalif = stats.total > 0 ? (stats.califSuma / stats.total) : 0;
    let estado = "Crítico (<80%)";
    if (pctCumplimiento >= 95) estado = "Excelente (≥95%)";
    else if (pctCumplimiento >= 85) estado = "Aceptable (≥85%)";
    else if (pctCumplimiento >= 80) estado = "Regular (80-84%)";

    return [
      empresa,
      stats.total,
      stats.aprobados,
      stats.rechazados,
      `${pctCumplimiento.toFixed(1)}%`,
      `${promCalif.toFixed(1)}%`,
      estado,
    ];
  });

  // Totales globales del período filtrado
  let totalPeriodo = 0;
  let aprobadosPeriodo = 0;
  let rechazadosPeriodo = 0;
  registros.forEach((r) => {
    totalPeriodo++;
    if (esContenedorAprobado(r)) aprobadosPeriodo++;
    else rechazadosPeriodo++;
  });
  const pctGlobalPeriodo = totalPeriodo > 0 ? (aprobadosPeriodo / totalPeriodo) * 100 : 0;

  // Armar matriz AOA para la Hoja de Indicadores
  const aoaIndicadores = [
    ["INDICADORES DE LIBERACIÓN DE TRANSPORTE (LOG-FO-101)"],
    ["Período evaluado:", periodo, "Fecha de reporte:", new Date().toLocaleDateString("es-GT")],
    [],
    ["1. RESUMEN EJECUTIVO GLOBAL"],
    ["Métrica", "Valor"],
    ["Total de Unidades / Contenedores Inspeccionados", totalPeriodo],
    ["Contenedores Aprobados (Verde)", aprobadosPeriodo],
    ["Contenedores Rechazados (Rojo)", rechazadosPeriodo],
    ["% de Cumplimiento Global del Período", `${pctGlobalPeriodo.toFixed(1)}%`],
    [],
    ["2. INDICADORES MENSUALES Y % ACUMULADO HASTA EL MES EN CURSO"],
    [
      "Mes / Año",
      "Total Inspecciones (Mes)",
      "Aprobadas (Mes)",
      "Rechazadas (Mes)",
      "% Cumplimiento Mes",
      "Acumulado Inspecciones (Año)",
      "Acumulado Aprobadas (Año)",
      "% Cumplimiento Acumulado Año"
    ],
    ...filasMesesAOA,
    [],
    ["3. DESEMPEÑO POR EMPRESA / TRANSPORTE (PROVEEDORES UNIFICADOS)"],
    [
      "Empresa / Transporte",
      "Total Inspecciones",
      "Aprobadas",
      "Rechazadas",
      "% Cumplimiento",
      "Calificación Promedio",
      "Desempeño Operativo"
    ],
    ...filasProveedoresAOA,
  ];

  const hoja2 = window.XLSX.utils.aoa_to_sheet(aoaIndicadores);
  hoja2["!cols"] = [
    { wch: 36 }, // Columna 1 (Títulos / Empresas / Meses)
    { wch: 25 }, // Columna 2
    { wch: 18 }, // Columna 3
    { wch: 18 }, // Columna 4
    { wch: 22 }, // Columna 5
    { wch: 28 }, // Columna 6
    { wch: 26 }, // Columna 7
    { wch: 30 }, // Columna 8
  ];

  // Crear libro con las 2 hojas
  const libro = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(libro, hoja1, "Detalle Liberaciones");
  window.XLSX.utils.book_append_sheet(libro, hoja2, "Indicadores y Métricas");

  window.XLSX.writeFile(libro, filtros.prefijo ? `Liberacion_Contenedores_${busqueda.texto.replace(/[^\w-]+/g, "_")}.xlsx` : `Liberacion_Contenedores_${desde}_al_${hasta}.xlsx`);

  mostrarToast(`Se descargó el libro Excel con Detalle e Indicadores exitosamente (${registros.length} registros).`, "exito");
}

