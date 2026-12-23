// =========================================================
// reporte-nuevo.js
// Levantar un reporte de hallazgo (hub/reportes/nuevo.html). Antes vivía en
// /inspector.html, que ahora solo redirige aquí. Lo que se llena se guarda
// como borrador en el dispositivo hasta enviarlo.
// =========================================================

import { mostrarToast } from "./utils.js";
import { prepararPagina, avisosSinVer } from "./reportes-comun.js";

let usuarioActual = null;
let perfilActual = null;
let fotosAdjuntas = []; // { url, subiendo, progreso }
let planoPunto = null;
let zonaSeleccionId = null;
let promesaMarcoPlano = null;
let reporteEnviadoConExito = false;

// ---------------------------------------------------------------------------
// INTEGRACIÓN CON SIG-FO-115: cuando un inspector marca un criterio como "No
// cumple" en ese sistema, un botón "+ Agregar reporte" abre esta página con
// estos query params (todos opcionales, se ignoran si no vienen):
//   ?turno=1&fecha=YYYY-MM-DD&proceso=...&categoria=...&descripcion=...
//
// Además del query string, SIG-FO-115 deja el MISMO contenido en
// localStorage (clave CLAVE_SIGFO115_PENDIENTE) junto con el contexto para
// volver al recorrido (área y aspecto exactos). Son dos canales a propósito:
// algunos servidores locales reescriben la URL y se comen el query string,
// y ambas páginas viven en el mismo origen, así que localStorage siempre
// llega. El query string manda cuando está presente.
// ---------------------------------------------------------------------------
const MAPA_TURNO_SIGFO115 = { "1": "Turno #1", "2": "Turno #2", "3": "Turno #3" };
const CLAVE_SIGFO115_PENDIENTE = "sigfo115_reporte_pendiente";
const CLAVE_SIGFO115_CREADO = "sigfo115_reporte_creado";

// Un contexto abandonado (el inspector abrió el formulario y nunca lo envió)
// no debe precargar un reporte suelto que se cree horas después: pasado este
// margen se ignora. Un reporte se llena en minutos, no en horas.
const VIGENCIA_CONTEXTO_MS = 2 * 60 * 60 * 1000;

function leerContextoSigFo115Guardado() {
  try {
    const crudo = localStorage.getItem(CLAVE_SIGFO115_PENDIENTE);
    if (!crudo) return null;
    const ctx = JSON.parse(crudo);
    if (!ctx?.creadoEn || Date.now() - ctx.creadoEn > VIGENCIA_CONTEXTO_MS) {
      localStorage.removeItem(CLAVE_SIGFO115_PENDIENTE);
      return null;
    }
    return ctx;
  } catch {
    return null; // localStorage no disponible o dato corrupto
  }
}

function leerParametrosSigFo115() {
  const params = new URLSearchParams(location.search);
  const ctx = leerContextoSigFo115Guardado();
  return {
    turno: params.get("turno") || ctx?.turno || null,
    fecha: params.get("fecha") || ctx?.fecha || null,
    proceso: params.get("proceso") || ctx?.proceso || null,
    categoria: params.get("categoria") || ctx?.categoria || null,
    descripcion: params.get("descripcion") || ctx?.descripcion || null,
    contexto: ctx
  };
}
const parametrosSigFo115 = leerParametrosSigFo115();

// Se permite cualquier rol (null): tanto inspectores como el admin pueden
// registrar reportes desde esta misma pantalla.
protegerPagina(null, (user, perfil, permisos) => {
  usuarioActual = user;
  perfilActual = perfil;
  prepararPagina(perfil, permisos);
  inicializarFormulario().catch((error) => {
    console.error("No se pudo preparar el formulario:", error);
    mostrarAviso("No se pudieron cargar los procesos y categorías. Revisa tu conexión y recarga la página.", "error");
  });
  avisosSinVer(user.uid).then((avisos) => {
    if (!avisos.length) return;
    const enlace = document.getElementById("aviso-correcciones");
    enlace.textContent = avisos.length === 1
      ? "El coordinador respondió a un reporte tuyo. Ver\u00a0→"
      : `El coordinador respondió a ${avisos.length} reportes tuyos. Ver\u00a0→`;
    enlace.classList.remove("oculto");
  });
});

async function inicializarFormulario() {
  // Fecha/hora automática y editable
  const ahora = new Date();
  ahora.setMinutes(ahora.getMinutes() - ahora.getTimezoneOffset());
  document.getElementById("fechaHora").value = ahora.toISOString().slice(0, 16);

  // Turno de la inspección
  const selectTurno = document.getElementById("turno");
  NIVELES_TURNO_REPORTE.forEach((t) => {
    const opt = document.createElement("option");
    opt.value = t;
    opt.textContent = t;
    selectTurno.appendChild(opt);
  });

  // Autocompletar zona y proceso (con creación en línea)
  crearAutocompletarConCreacion({
    inputEl: document.getElementById("zona"),
    listaEl: document.getElementById("lista-zona"),
    coleccion: colZonas,
    uidUsuario: usuarioActual.uid,
    onSeleccion: (nombre, id) => { 
      zonaSeleccionId = id; 
      guardarBorrador();
    }
  });

  // Await select populations to ensure we can restore select draft values
  await Promise.all([
    poblarSelectProcesos(document.getElementById("proceso"), parametrosSigFo115.proceso || undefined, "(desde SIG-FO-115)"),
    poblarSelectCategorias(document.getElementById("categoria"), parametrosSigFo115.categoria || undefined, "(desde SIG-FO-115)")
  ]);

  ["proceso", "categoria"].forEach((id) => { document.getElementById(id).options[0].textContent = "Elegir…"; });

  // Plano real de la planta (imagen). Único mecanismo de ubicación: el
  // inspector toca el plano con el dedo para marcar el hallazgo — ya no se
  // pide el GPS del dispositivo.
  promesaMarcoPlano = cargarPlanoImagenReal(document.getElementById("contenedor-plano"));
  const marco = await promesaMarcoPlano;

  habilitarSeleccionPuntoPlanoReal(marco, (punto) => {
    planoPunto = punto;
    document.getElementById("ayuda-plano").textContent = "Punto marcado. Toca otro lugar para moverlo.";
    guardarBorrador();
  });

  // Fotos
  document.getElementById("boton-agregar-foto").addEventListener("click", (e) => {
    if (fotosAdjuntas.length >= 3) { e.preventDefault(); mostrarToast("Máximo 3 fotografías por reporte.", "alerta"); }
  });
  document.getElementById("input-foto").addEventListener("change", manejarSeleccionFoto);

  document.getElementById("form-reporte").addEventListener("submit", enviarReporte);
  document.getElementById("btn-nuevo-reporte").addEventListener("click", reiniciarFormularioParaNuevoReporte);

  // Cargar borrador si existe
  await cargarBorrador();

  // Registrar escuchadores para guardado automático del borrador
  registrarEscuchadoresBorrador();

  // Precarga de SIG-FO-115: se aplica AL FINAL a propósito, para que gane
  // sobre cualquier borrador local viejo que hubiera quedado guardado (esta
  // pestaña se abre nueva desde otro sistema con datos frescos del criterio
  // incumplido, no debe pisarla un borrador de un reporte anterior sin
  // relación con esto).
  aplicarPrellenadoDesdeSigFo115(parametrosSigFo115);
}

function aplicarPrellenadoDesdeSigFo115(params) {
  const huboPrellenado =
    params.turno || params.fecha || params.proceso || params.categoria || params.descripcion;
  if (!huboPrellenado) return;

  if (params.turno && MAPA_TURNO_SIGFO115[params.turno]) {
    document.getElementById("turno").value = MAPA_TURNO_SIGFO115[params.turno];
  }

  if (params.fecha) {
    const [anio, mes, dia] = params.fecha.split("-").map(Number);
    if (anio && mes && dia) {
      const actual = document.getElementById("fechaHora").value; // "YYYY-MM-DDTHH:MM"
      const horaActual = actual && actual.includes("T") ? actual.split("T")[1] : new Date().toTimeString().slice(0, 5);
      const fechaFormateada = `${String(anio).padStart(4, "0")}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
      document.getElementById("fechaHora").value = `${fechaFormateada}T${horaActual}`;
    }
  }

  if (params.descripcion) {
    document.getElementById("descripcion").value = params.descripcion;
  }

  // Proceso: ya se preseleccionó al poblar el <select> (ver
  // poblarSelectProcesos más arriba, que ya resuelve el valor recibido
  // contra el catálogo sin distinguir mayúsculas/acentos); aquí solo lo
  // bloqueamos y avisamos por qué, porque ya se sabe de qué proceso viene
  // la inspección. NO se reasigna .value aquí para no pisar esa resolución
  // con el texto crudo que mandó SIG-FO-115.
  if (params.proceso) {
    const selectProceso = document.getElementById("proceso");
    selectProceso.disabled = true;
    if (!document.getElementById("ayuda-proceso-bloqueado")) {
      const ayuda = document.createElement("p");
      ayuda.id = "ayuda-proceso-bloqueado";
      ayuda.className = "nrep__ayuda";
      ayuda.textContent = "Viene de tu recorrido de PPRs; no se puede cambiar aquí.";
      selectProceso.insertAdjacentElement("afterend", ayuda);
    }
  }

  // Categoría: viene del título de la sección del checklist (el "campo de
  // inspección"). A diferencia del proceso, SÍ queda editable a propósito —
  // la sección del checklist y el catálogo de categorías de Reportes no
  // siempre son la misma clasificación, así que el inspector la corrige si
  // hace falta. Ya quedó preseleccionada al poblar el <select>; aquí solo se
  // explica de dónde salió.
  if (params.categoria) {
    const selectCategoria = document.getElementById("categoria");
    if (!document.getElementById("ayuda-categoria-precargada")) {
      const ayuda = document.createElement("p");
      ayuda.id = "ayuda-categoria-precargada";
      ayuda.className = "nrep__ayuda";
      ayuda.textContent = "Viene de tu recorrido de PPRs; cámbiala si no corresponde.";
      selectCategoria.insertAdjacentElement("afterend", ayuda);
    }
  }

  // Si se llegó desde un criterio "No cumple" concreto, el botón de la
  // pantalla de confirmación debe regresar al recorrido en vez de ofrecer
  // solo "registrar otro reporte" (ver enviarReporte).
  if (params.contexto?.aspectoId) {
    mostrarAviso(
      "Datos traídos de tu recorrido de PPRs. Al enviarlo podrás volver a la inspección.",
      "info"
    );
  }

  // El borrador local se actualiza para que quede consistente si el
  // inspector recarga la página sin haber enviado el reporte todavía.
  guardarBorrador();
}

/**
 * Cierra el círculo con SIG-FO-115 cuando el reporte se creó desde un
 * criterio "No cumple" de un recorrido: deja en localStorage un resumen
 * SIN fotos (solo texto: qué se encontró, categoría, zona y hora) para que
 * el recorrido lo muestre como historial bajo ese mismo aspecto, y activa
 * el botón que devuelve al inspector justo donde se quedó.
 *
 * Las fotos se omiten a propósito: ya viven en el reporte de este sistema y
 * el recorrido solo necesita la constancia de que el hallazgo se reportó.
 */
function notificarReporteCreadoASigFo115(reporteId, datos) {
  const ctx = parametrosSigFo115.contexto;
  if (!ctx?.aspectoId) return;

  try {
    localStorage.setItem(CLAVE_SIGFO115_CREADO, JSON.stringify({
      reporteId,
      fecha: ctx.fecha,
      turno: ctx.turno,
      areaId: ctx.areaId,
      aspectoId: ctx.aspectoId,
      resumen: {
        descripcion: datos.descripcion,
        categoria: datos.categoria,
        zona: datos.zona,
        proceso: datos.proceso,
        fechaHora: datos.fechaHoraInput
      },
      creadoEn: Date.now()
    }));
    // El contexto de ida ya se consumió: si el inspector se queda en esta
    // pantalla y crea otro reporte suelto, no debe reusarse.
    localStorage.removeItem(CLAVE_SIGFO115_PENDIENTE);
  } catch {
    /* Sin localStorage no se puede pasar el resumen; el reporte igual se creó. */
  }

  const btnVolver = document.getElementById("btn-volver-inspeccion");
  const destino = ctx.volver || "/hub/sig-fo-115/index.html";
  btnVolver.classList.remove("oculto");
  btnVolver.addEventListener("click", () => { window.location.href = destino; });
}

/**
 * Reinicia el formulario para registrar otro reporte SIN recargar la
 * página completa. Antes esto hacía window.location.reload(), lo que
 * reiniciaba Firebase, los listeners de catálogos y volvía a descargar el
 * plano cada vez — con muchos reportes por turno, era una causa real de
 * consumo de batería. Ahora solo se limpia el estado del formulario.
 */
async function reiniciarFormularioParaNuevoReporte() {
  fotosAdjuntas = [];
  planoPunto = null;
  // Se reactiva la advertencia de "salir sin guardar": aplica al reporte
  // NUEVO que está por empezar, no al que ya se envió con éxito.
  reporteEnviadoConExito = false;
  limpiarBorrador();

  const ahora = new Date();
  ahora.setMinutes(ahora.getMinutes() - ahora.getTimezoneOffset());
  document.getElementById("fechaHora").value = ahora.toISOString().slice(0, 16);
  document.getElementById("turno").value = "";
  document.getElementById("zona").value = "";
  // El "Registrar otro reporte" arranca un reporte nuevo sin relación con el
  // que llegó precargado desde SIG-FO-115 (si fue el caso): se libera el
  // proceso para que el inspector pueda elegir cualquiera normalmente.
  const selectProceso = document.getElementById("proceso");
  selectProceso.disabled = false;
  selectProceso.value = "";
  document.getElementById("ayuda-proceso-bloqueado")?.remove();
  document.getElementById("ayuda-categoria-precargada")?.remove();
  document.getElementById("btn-volver-inspeccion").classList.add("oculto");
  // Este reporte nuevo ya no pertenece al criterio de SIG-FO-115 del que se
  // venía: se corta el vínculo para no volver a mandar un resumen al
  // recorrido ni reusar la precarga.
  parametrosSigFo115.contexto = null;
  try { localStorage.removeItem(CLAVE_SIGFO115_PENDIENTE); } catch {}
  document.getElementById("categoria").value = "";
  document.getElementById("descripcion").value = "";
  renderizarFotos();

  const btnEnviar = document.getElementById("btn-enviar");
  btnEnviar.disabled = false;
  btnEnviar.textContent = "Enviar reporte";

  document.getElementById("mensaje-global").classList.add("oculto");
  document.getElementById("vista-confirmacion").classList.add("oculto");
  document.getElementById("vista-formulario").classList.remove("oculto");
  window.scrollTo({ top: 0, behavior: "smooth" });

  const marco = await promesaMarcoPlano;
  marco.querySelector(".plano-real-capa-puntos").innerHTML = "";
  const btnVerCompleto = marco.parentElement.querySelector('.plano-zoom-controles button[data-accion="completo"]');
  if (btnVerCompleto) btnVerCompleto.click();
  document.getElementById("ayuda-plano").textContent = "Toca el plano en el punto exacto del hallazgo.";
}

async function manejarSeleccionFoto(e) {
  const archivo = e.target.files[0];
  e.target.value = "";
  if (!archivo) return;
  if (fotosAdjuntas.length >= 3) { mostrarToast("Máximo 3 fotografías por reporte.", "alerta"); return; }

  const idFoto = "foto-" + Date.now();
  fotosAdjuntas.push({ id: idFoto, url: null, subiendo: true, progreso: 0, error: null });
  renderizarFotos();

  try {
    const url = await procesarYSubirFoto(archivo, (pct) => {
      const f = fotosAdjuntas.find((x) => x.id === idFoto);
      if (f) { f.progreso = pct; renderizarFotos(); }
    });
    const f = fotosAdjuntas.find((x) => x.id === idFoto);
    f.url = url; f.subiendo = false;
    renderizarFotos();
    guardarBorrador();
  } catch (err) {
    console.error(err);
    fotosAdjuntas = fotosAdjuntas.filter((x) => x.id !== idFoto);
    mostrarToast("No se pudo subir la foto. " + err.message, "error");
    renderizarFotos();
  }
}

function renderizarFotos() {
  const grid = document.getElementById("grid-fotos");
  const botonAgregar = document.getElementById("boton-agregar-foto");
  grid.querySelectorAll(".foto-miniatura").forEach((el) => el.remove());

  fotosAdjuntas.forEach((f) => {
    const div = document.createElement("div");
    div.className = "foto-miniatura";
    if (f.url) {
      div.innerHTML = `<img src="${escHtml(f.url)}" alt="Foto adjunta"><button type="button" class="quitar" aria-label="Quitar foto" data-id="${escHtml(f.id)}"><svg class="icono" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>`;
    } else {
      div.innerHTML = `<span>Subiendo ${f.progreso}%</span>
                        <div class="barra-progreso" style="width:${f.progreso}%;"></div>`;
    }
    grid.insertBefore(div, botonAgregar);
  });

  botonAgregar.classList.toggle("oculto", fotosAdjuntas.length >= 3);

  grid.querySelectorAll(".quitar").forEach((btn) => {
    btn.addEventListener("click", () => {
      fotosAdjuntas = fotosAdjuntas.filter((x) => x.id !== btn.dataset.id);
      renderizarFotos();
      guardarBorrador();
    });
  });
}

function mostrarAviso(texto, tipo) {
  const el = document.getElementById("mensaje-global");
  el.textContent = texto;
  el.className = "nrep__aviso nrep__aviso--" + tipo;
  el.classList.remove("oculto");
  el.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function enviarReporte(e) {
  e.preventDefault();

  const turno = document.getElementById("turno").value;
  const zona = document.getElementById("zona").value.trim();
  const proceso = document.getElementById("proceso").value.trim();
  const categoria = document.getElementById("categoria").value.trim();
  const descripcion = document.getElementById("descripcion").value.trim();

  // Se dice todo lo que falta de una vez, en el orden de la pantalla.
  const faltan = [
    [fotosAdjuntas.length, "una foto", "grid-fotos"],
    [descripcion, "la descripción", "descripcion"],
    [categoria, "la categoría", "categoria"],
    [zona, "la zona", "zona"],
    [proceso, "el proceso", "proceso"],
    [planoPunto, "el punto en el plano", "contenedor-plano"],
    [document.getElementById("fechaHora").value, "la fecha y hora", "fechaHora"],
    [turno, "el turno", "turno"]
  ].filter(([valor]) => !valor);
  document.querySelectorAll(".nrep__falta").forEach((el) => el.classList.remove("nrep__falta"));
  if (faltan.length) {
    faltan.forEach(([, , id]) => document.getElementById(id).classList.add("nrep__falta"));
    mostrarToast(`Falta: ${faltan.map(([, nombre]) => nombre).join(", ")}.`, "error");
    document.getElementById(faltan[0][2]).scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  if (fotosAdjuntas.some((f) => f.subiendo)) {
    mostrarToast("Espera un momento: todavía se está subiendo una foto.", "alerta");
    return;
  }
  if (!navigator.onLine) {
    mostrarToast("Sin conexión. Lo que llenaste queda guardado aquí; envíalo cuando tengas señal.", "error");
    return;
  }

  const btn = document.getElementById("btn-enviar");
  btn.disabled = true;
  btn.textContent = "Enviando…";

  const fechaHoraInput = document.getElementById("fechaHora").value;

  try {
    const referencia = await colReportes.add({
      fechaHora: firebase.firestore.Timestamp.fromDate(new Date(fechaHoraInput)),
      inspectorUid: usuarioActual.uid,
      inspectorNombre: perfilActual.nombre || perfilActual.correo,
      inspectorPuesto: perfilActual.puesto || null,
      turno,
      zona,
      proceso,
      descripcion,
      categoria,
      fotos: fotosAdjuntas.map((f) => f.url),
      // El GPS del dispositivo ya no se pide; la ubicación se marca solo con
      // el dedo sobre el plano (planoPunto). Se guardan como null para
      // mantener el mismo esquema que usan los reportes antiguos.
      gps: null,
      gpsError: null,
      planoPunto,
      estado: "pendiente",
      gravedad: null,
      validadoPor: null,
      validadoPorNombre: null,
      fechaValidacion: null,
      historialValidacion: [],
      creadoEn: firebase.firestore.FieldValue.serverTimestamp()
    });

    limpiarBorrador();
    reporteEnviadoConExito = true;
    notificarReporteCreadoASigFo115(referencia.id, {
      turno, zona, proceso, categoria, descripcion, fechaHoraInput
    });
    document.getElementById("enlace-ver-reporte").href = `historial.html?ver=${referencia.id}`;
    document.getElementById("vista-formulario").classList.add("oculto");
    document.getElementById("mensaje-global").classList.add("oculto");
    window.scrollTo(0, 0);
    document.getElementById("vista-confirmacion").classList.remove("oculto");
  } catch (err) {
    console.error(err);
    let msj = "No se pudo enviar el reporte. ";
    msj += (err.code === "unavailable") ? "Sin conexión: intenta de nuevo cuando tengas señal." : "Intenta de nuevo.";
    mostrarAviso(msj, "error");
    btn.disabled = false;
    btn.textContent = "Enviar reporte";
  }
}

// --- BORRADORES LOCALES & UX DE SALIDA PROTEGIDA ---------------------------
function obtenerClaveBorrador() {
  return usuarioActual ? `cogusa_reporte_borrador_${usuarioActual.uid}` : null;
}

function guardarBorrador() {
  const clave = obtenerClaveBorrador();
  if (!clave) return;
  
  const borrador = {
    fechaHora: document.getElementById("fechaHora").value,
    turno: document.getElementById("turno").value,
    zona: document.getElementById("zona").value,
    proceso: document.getElementById("proceso").value,
    categoria: document.getElementById("categoria").value,
    descripcion: document.getElementById("descripcion").value,
    fotosAdjuntas: fotosAdjuntas.filter(f => !f.subiendo && f.url), // solo fotos subidas con éxito
    planoPunto: planoPunto
  };
  localStorage.setItem(clave, JSON.stringify(borrador));
}

async function cargarBorrador() {
  const clave = obtenerClaveBorrador();
  if (!clave) return;
  
  const datosStr = localStorage.getItem(clave);
  if (!datosStr) return;
  
  try {
    const borrador = JSON.parse(datosStr);
    if (!borrador) return;
    
    // Validar si el borrador contiene alguna información útil antes de avisar
    const tieneContenido = borrador.turno || borrador.zona || borrador.proceso || 
                           borrador.categoria || borrador.descripcion || 
                           (borrador.fotosAdjuntas && borrador.fotosAdjuntas.length > 0) || 
                           borrador.planoPunto;
    if (!tieneContenido) return;
    
    if (borrador.fechaHora) document.getElementById("fechaHora").value = borrador.fechaHora;
    if (borrador.turno) document.getElementById("turno").value = borrador.turno;
    if (borrador.zona) document.getElementById("zona").value = borrador.zona;
    if (borrador.proceso) document.getElementById("proceso").value = borrador.proceso;
    if (borrador.categoria) document.getElementById("categoria").value = borrador.categoria;
    if (borrador.descripcion) document.getElementById("descripcion").value = borrador.descripcion;
    
    if (borrador.fotosAdjuntas && borrador.fotosAdjuntas.length > 0) {
      fotosAdjuntas = borrador.fotosAdjuntas;
      renderizarFotos();
    }
    
    if (borrador.planoPunto) {
      planoPunto = borrador.planoPunto;
      if (promesaMarcoPlano) {
        const marco = await promesaMarcoPlano;
        marcarPinEnPlano(marco, planoPunto);
        enfocarPuntoPlano(marco, planoPunto);
      }
    }
    
    mostrarAviso("Recuperamos el reporte que dejaste a medias.", "info");
  } catch (e) {
    console.error("Error al restaurar el borrador local:", e);
  }
}

function limpiarBorrador() {
  const clave = obtenerClaveBorrador();
  if (clave) localStorage.removeItem(clave);
}

function registrarEscuchadoresBorrador() {
  const campos = ["fechaHora", "turno", "zona", "proceso", "categoria", "descripcion"];
  campos.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener("input", guardarBorrador);
      el.addEventListener("change", guardarBorrador);
    }
  });
}

function tieneCambiosSinGuardar() {
  const turno = document.getElementById("turno")?.value || "";
  const zona = document.getElementById("zona")?.value.trim() || "";
  const proceso = document.getElementById("proceso")?.value.trim() || "";
  const categoria = document.getElementById("categoria")?.value.trim() || "";
  const descripcion = document.getElementById("descripcion")?.value.trim() || "";
  
  return (turno !== "" || zona !== "" || proceso !== "" || categoria !== "" || 
          descripcion !== "" || fotosAdjuntas.length > 0 || planoPunto !== null);
}

window.addEventListener("beforeunload", (e) => {
  if (reporteEnviadoConExito) return;
  if (tieneCambiosSinGuardar()) {
    e.preventDefault();
    e.returnValue = ""; // requerido para navegadores modernos
  }
});
