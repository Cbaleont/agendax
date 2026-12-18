# AgendaX

Un producto de CODEX. App para organizar grupos, proyectos, tareas y agenda.
Funciona en PC y celular (PWA). Antes se llamaba "Chronos": al abrirla por
primera vez, los datos guardados con el nombre anterior se pasan solos a AgendaX.

## Cómo está armada

- `public/`: la pantalla (HTML, CSS, JS, íconos). Funciona sin internet.
- `server/index.js`: el servidor (Node + Express + SQLite incluido en Node 24).
  Entrega la pantalla, maneja las cuentas y sincroniza las tareas.
- `data/`: la base de datos en tu PC (no se sube a Git).

## Abrirla en tu PC

```
npm install
npm start
```

Luego abre http://localhost:8080 (usa siempre el puerto 8080: ahí están
tus datos del navegador).

## Publicada en Railway

Railway la instala desde GitHub (`Cbaleont/agendax`, rama `main`) con
`npm start`. Variables del servicio:

| Variable | Valor |
|---|---|
| `NODE_ENV` | `production` |
| `DB_PATH` | `/data/agendax.db` (volumen montado en `/data`) |
| `REGISTRO_CODIGO` | opcional: código para que otras personas creen cuenta |

Sin `REGISTRO_CODIGO`, solo se puede crear la **primera** cuenta (la tuya);
después nadie más puede registrarse.

## Cuentas y sincronización

- Menú → **☁️ Entrar para sincronizar** → usuario y contraseña.
- Cada grupo, proyecto y tarea se sube por separado: si cambias cosas
  distintas en el PC y el celular, no se pierde ninguna.
- Sin internet la app sigue funcionando; al volver la conexión se pone al día.
- Contraseñas cifradas (bcrypt), sesión en cookie segura, máximo 10 intentos
  de entrar cada 15 minutos.

## Eventos y etiquetas

- Al crear algo eliges **📋 Tarea** o **📅 Evento** (o "＋ Evento" en la Agenda).
- Un evento no va en ningún proyecto: tiene fecha, hora de inicio y fin, lugar,
  recordatorio, repetición y una **etiqueta** de color (💼 Trabajo, 🏠 Personal,
  🎉 Social… se pueden crear más con ✏️ Etiquetas).
- Aparece en Agenda (Día: bloque del alto de su duración), Hoy y Próximos 7 días;
  no se completa ni cuenta como tarea pendiente.
- En la Agenda, tocar una etiqueta la esconde o la muestra (también "Tareas").
- Las etiquetas se guardan en el servidor como piezas `label` (id con el usuario,
  p. ej. `lbl-trabajo-593991234567`, para no chocar entre personas).
- **Compartir un evento**: campo **👥 Invitados** debajo de Lugar (también en un evento nuevo:
  se guarda solo y se abre Compartir). Muestra "Con: …"; en la Agenda sale 👥 y la cantidad.
- **Compartir una etiqueta**: 👥 en ✏️ Etiquetas; la otra persona ve y edita todos
  los eventos de esa etiqueta (un evento "cuelga" de su etiqueta en el servidor).

## Cuentas: celular + nombre

- Se entra con el **celular** (se puede escribir como en Ecuador: 0991234567) y
  la contraseña. Los demás ven tu **nombre**.
- Las cuentas creadas antes (con usuario de texto) siguen entrando con su
  usuario; la app les pide una vez su celular y nombre.
- Aún no se verifica el número por SMS/WhatsApp (queda para cuando se hagan los
  avisos por WhatsApp).
- **Panel de cuentas** (📊, solo la primera cuenta, la del administrador):
  total, nuevas por semana, quién invitó a quién, último uso y cuántos
  proyectos/tareas tiene cada cuenta. Nunca muestra el contenido de las tareas.

## Compartir

- En un grupo o proyecto: **👥 Compartir**. En una tarea: ábrela → **👥 Compartir**.
- Si la otra persona ya usa AgendaX, escribe su usuario. Si no, **Invitar por
  WhatsApp**: se manda un enlace que sirve una sola vez y vence en 7 días. Con
  ese enlace la persona crea su cuenta (sin enlace no se pueden crear cuentas).
- Quien recibe algo compartido puede verlo y editarlo. Solo el dueño puede
  eliminar un grupo o proyecto completo y decidir con quién se comparte.
- Cualquiera puede salirse de lo que le compartieron (**Compartir → Salir**).
- En un proyecto compartido se ven los nombres de quienes lo comparten.
- Una tarea se puede **asignar a varias personas** del proyecto; cada una la ve
  en **👤 Asignadas a mí**.
- **Ocultar:** una tarea (en su ventana) o un depósito completo (menú ⋯) se
  puede ocultar a ciertas personas. Lo controla el servidor: esas tareas no
  llegan a sus dispositivos. Los depósitos los oculta solo el dueño del
  proyecto; una tarea, el dueño del proyecto o quien la creó.

## Archivos

| Archivo (dentro de `public/`) | Para qué sirve |
|---|---|
| `index.html` | La estructura de la pantalla: menú, lista y ventanas |
| `css/styles.css` | El diseño: colores, tamaños y la versión para celular |
| `js/app.js` | La lógica: guardar tareas, dibujar las vistas, la agenda |
| `js/sync.js` | Entrar con tu usuario y sincronizar con el servidor |
| `manifest.json` | Hace que la app se pueda instalar con su nombre e ícono |
| `sw.js` | Permite que la app abra sin internet |
| `icons/icon.svg` | El logo oficial de AgendaX (dibujo) |
| `icons/agendax-logo.png` | El logo en alta resolución |

## Dónde se guardan los datos

En el navegador de cada dispositivo (localStorage) y, si entraste con tu
usuario, también en el servidor (Railway), que mantiene todos tus
dispositivos iguales. **Exportar copia de seguridad** sigue disponible.

## Depósitos (tablero tipo Planner)

Cada proyecto se ve como un tablero de columnas llamadas **depósitos**
(por ejemplo: Por hacer, En curso, Hecho). Todo proyecto nuevo empieza con
el depósito "Tareas pendientes".

- **Agregar tarea** arriba de cada columna (Enter para agregar varias seguidas).
- **Arrastrar** tarjetas entre depósitos o para ordenarlas (en PC).
- En el celular: abre la tarea y cambia el campo **Depósito**.
- Toca el nombre del depósito para renombrarlo; el menú **⋯** permite
  moverlo a la izquierda/derecha o eliminarlo (sus tareas pasan a otro depósito).
- El botón **Tablero / Lista** cambia la forma de ver el proyecto.

## Tareas que se repiten

En la ventana de la tarea, el campo **Repetir** ofrece: cada día, días
laborables, cada semana, cada 2 semanas, cada mes, cada año, o
**Personalizado** (cada N días/semanas/meses/años; días de la semana a
elegir; "el día 15" o "el segundo lunes / último viernes de cada mes").
Opcionalmente, una fecha en que termina la serie.

- Al **completar** una tarea que se repite, se crea sola la siguiente, con
  la misma hora, proyecto, depósito, prioridad y recordatorio.
- Si la desmarcas, se quita la siguiente que se había creado.
- Si el día no existe en ese mes (31 en febrero), se usa el último día.
- La **Agenda** muestra con borde punteado las repeticiones futuras.

## Recordatorios

Cada tarea con fecha puede tener un recordatorio (a la hora, 5/15/30 min,
1 hora o 1 día antes). Si la tarea no tiene hora, se toma las 09:00.
El aviso aparece dentro de la app y, si diste permiso, como notificación
del sistema, con botones **Completar** y **Posponer 10 min**.

Importante: por ahora los avisos solo suenan **mientras la app está abierta**
(aunque sea minimizada o en otra pestaña). Para recibirlos con la app cerrada
hace falta un servidor de notificaciones push (paso de sincronización).

## Próximos pasos

1. ~~Recordatorios con notificaciones~~ ✅
2. Publicarla en internet para instalarla en el celular
3. Sincronización entre dispositivos y avisos con la app cerrada (Supabase)

## Filtro por persona

- En proyectos y grupos (Tablero y Lista) y en la Agenda hay un selector **👤 Persona**:
  Todos, Lo mío (asignado a mí o sin asignar y mío), Sin asignar, o una persona.
- En un proyecto, la vista **👥 Por persona** muestra una columna por persona.
- Se recuerda la elección (por separado para proyectos y Agenda) y se ve el aviso
  "Mostrando: … · Quitar filtro".

## Copia de seguridad (administrador)

- En el Panel de cuentas: **⬇️ Descargar copia** baja `agendax-copia-AAAA-MM-DD.db`
  (toda la base de datos, hecha con `VACUUM INTO`; solo la primera cuenta puede).
- Tiene datos de todas las personas: guardarla en un disco privado, nunca en git.
- Para restaurar: detener el servicio y poner ese archivo como `/data/agendax.db`.

## Instalar la app (`public/js/install.js`)

- Menú → **📲 Instalar la app** (se oculta si ya está instalada).
- Android y PC con Chrome/Edge: instala con un toque (`beforeinstallprompt`), o pasos del menú ⋮.
- iPhone/iPad: pasos con Safari → Compartir → "Añadir a pantalla de inicio";
  avisa si iOS es menor a 16.4 (sin recordatorios) o si se abrió dentro de WhatsApp/Facebook.
- Después de entrar o registrarse en el celular, la guía aparece sola una vez.

## Compartir solo algunos depósitos

- Al compartir un proyecto se elige **"Todo el proyecto"** o **"Solo estos depósitos"**.
  Vale para agregar por celular y para el enlace de invitación (el límite va dentro del enlace).
- Se guarda en `shares.only_buckets` (e `invites.only_buckets`). El servidor no envía los
  demás depósitos ni sus tareas, y no deja editarlos. Si además le compartes el grupo, ve todo.
- Un depósito nuevo que crea esa persona queda dentro de lo que ve.
- En la lista de personas: "solo ve: …" y el botón **Qué ve** para cambiarlo.

## Compartir varias tareas juntas

- Botón **☑ Seleccionar** arriba (Hoy, Próximos, Todas, proyectos y grupos): se marcan
  tareas propias pendientes y la barra de abajo tiene **👥 Compartir**.
- Por celular (`/api/compartir/varias`) o con **un solo enlace** (`/api/invitar` con `ids`,
  guardado en `invites.task_ids`). La persona ve solo esas tareas, no el proyecto.

## Enlace de la reunión (eventos)

- Campo **🎥 Enlace de la reunión** (`meetingUrl`, solo `https://`). Si se pega en Lugar, se mueve solo.
- Botón **Unirse a Zoom/Meet/Teams…** en las tarjetas, la Agenda y el recordatorio
  (también en la notificación del sistema: acción `join` en `sw.js`).
- Los enlaces https en Notas se pueden tocar. Todo enlace se revisa otra vez al mostrarlo.

## Buscar a la persona al compartir

- **Personas frecuentes**: botones con quienes ya compartes algo (un toque y se agregan).
- **📇 Elegir de mis contactos**: Contact Picker del navegador (Chrome en Android). Solo llega el contacto elegido.
- Al escribir o elegir un número, `/api/compartir/buscar` dice si ya usa AgendaX (solo para el dueño de lo
  que se comparte, con límite de 40 consultas cada 15 min). Si no la usa: invitar por WhatsApp
  directo a ese número (`wa.me/<número>`).

## Ficha: ver sin editar

- Tocar un evento o una tarea (Hoy, Próximos, Agenda, proyectos, recordatorios) abre una ficha de solo lectura
  (`#detail-dialog`, `openDetail`). Para cambiarlo: **✏️ Editar**.
- Evento: fecha y duración, lugar con "Cómo llegar" (Google Maps), botón Unirse, invitados, quién lo creó,
  repetición, aviso y notas con enlaces.
- Tarea: proyecto › depósito, fecha, asignados, prioridad, pasos marcables y botón Completar.
- En el celular sale desde abajo (se cierra deslizando); en la PC, centrada (Esc o tocar afuera).

## Encuadre en iPhone

- En celular, los campos usan letra de 16 px (si es menor, Safari hace zoom y la pantalla queda corrida).
- Espacio libre para la barrita de abajo y la muesca (`env(safe-area-inset-*)`).
- `--vh-visible` (con `visualViewport`) achica las ventanas cuando se abre el teclado.

## Botones de las ventanas

- `.dialog-actions` queda fija abajo de cada ventana (sticky) y nunca se sale hacia el costado.
- En el celular: Guardar/Entrar a todo el ancho en su propia fila; Eliminar es solo un icono 🗑️ rojo.

## Colores del logo y calendarito

- Colores de la marca (en `styles.css`): verde del check `--logo-green`, rojo del calendario `--logo-red`,
  gris `--logo-gray`. Los botones usan un verde un poco más oscuro (`--primary: #15803d`) para que el texto
  blanco se lea bien. La barra del celular (`theme-color`) es el rojo del logo.
- `calIcon(fecha)` dibuja un calendarito con el mes y el día reales (el emoji 📅 siempre decía "July 17").
  `miniCal()` es la versión pequeña sin número.
- Lugares virtuales (Zoom, Meet, "virtual"…) muestran 💻 y no tienen "Cómo llegar".

## Invitación para quien ya tiene cuenta

- La ventana de invitación muestra "¿Ya tienes cuenta? Entrar"; al entrar, la invitación se acepta sola.
- Si al crear cuenta el celular ya existe (409), pasa solo a "Entrar" con el número escrito.
- Si se aceptó en el navegador (no en la app instalada), `#back-to-app-dialog` dice que vuelva a su app.

## Seguimiento (cumplimiento por persona)

- Vista **📊 Seguimiento** en el menú (todos los proyectos), y como modo en cada grupo y proyecto.
- Por persona: **Avance** (hechas/asignadas del período), **A tiempo** (hechas en o antes de su fecha,
  según `completedAt`), **Atrasadas** (pendientes vencidas, ahora) y **Por vencer** (próximos 7 días).
- Semáforo: 🟢 ≥80 % y nada atrasado · 🟡 60–79 % o 1–2 atrasadas · 🔴 <60 % o ≥3 atrasadas.
- Período: esta semana, este mes, últimos 3 meses o todo. Tocar un número muestra esas tareas.
- Solo se cuenta lo que cada usuario ya puede ver (los datos salen de sus propias tareas sincronizadas).

## Empresa, legal y tus datos

- **ℹ️ Acerca de AgendaX** (menú): versión, datos de CODEX ECUADOR CODEX-EC S.A.S. (RUC 0993297143001,
  Guayaquil), soporte por WhatsApp 099 109 5595 y soporte@codex-ec.com (atención virtual 24/7).
- Páginas públicas: `/acerca.html` (qué es AgendaX), `/legal/privacidad.html` y `/legal/terminos.html`
  (Ley Orgánica de Protección de Datos Personales). Conviene que un abogado las revise.
- Al crear la cuenta se muestra que acepta Términos y Privacidad.
- **Descargar mis datos** (la copia en JSON) y **Eliminar mi cuenta** (`/api/cuenta/eliminar`: pide escribir
  ELIMINAR y la contraseña). Borra el contenido de lo que creó (queda solo como "borrado" para que los demás
  dispositivos lo quiten), sus accesos, invitaciones y sesiones, y anonimiza la cuenta. El administrador no
  puede eliminarse desde la app.

## Icono de espera: la C de Corex Software

- `icons/corex-c.webp` (12 KB, sin fondo): el emblema doble C, recortado y achicado a 256 px.
- `.coin`: gira en 3D (rotateY) con grosor (capas más oscuras) y la cara de atrás no se ve al revés.
  Con "reducir movimiento" solo late.
- `showLoader(texto)` / `withLoader(texto, fn)`: solo aparece si la espera pasa de medio segundo.
  `api()` la usa sola en entrar, crear cuenta, aceptar invitación, compartir, eliminar cuenta y la primera
  sincronización. La sincronización automática de fondo no la muestra.
- `#splash`: al arrancar, solo se ve si la app tarda más de medio segundo en abrir.
