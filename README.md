# AgendaX

Un producto de CODEX. App para organizar grupos, proyectos, tareas y agenda.
Funciona en PC y celular (PWA). Antes se llamaba "Chronos": al abrirla por
primera vez, los datos guardados con el nombre anterior se pasan solos a AgendaX.

## Publicar en internet (GitHub Pages)

La app no necesita compilarse: se publican los mismos archivos de esta carpeta
que están guardados en Git. **Nunca** subas la carpeta completa a mano: tiene
copias de seguridad con datos personales (`agendax-*.json`, `chronos-*.json`),
que Git ignora a propósito.

1. Repositorio en GitHub llamado `agendax`.
2. `git push` de la rama `main`.
3. En GitHub: Settings → Pages → Deploy from a branch → `main` / `(root)`.
4. Queda en `https://<usuario>.github.io/agendax/`.

Los datos se guardan en el navegador de cada sitio: para pasar las tareas
de la versión local a la de internet, usa **Exportar** en una e **Importar**
(Combinar) en la otra.

## Archivos

| Archivo | Para qué sirve |
|---|---|
| `index.html` | La estructura de la pantalla: menú, lista y ventanas |
| `css/styles.css` | El diseño: colores, tamaños y la versión para celular |
| `js/app.js` | La lógica: guardar tareas, dibujar las vistas, la agenda |
| `manifest.json` | Hace que la app se pueda instalar con su nombre e ícono |
| `sw.js` | Permite que la app abra sin internet |
| `icons/icon.svg` | El logo oficial de AgendaX (dibujo) |
| `icons/agendax-logo.png` | El logo en alta resolución |

## Cómo abrirla en tu PC

En una terminal, dentro de esta carpeta:

```
python -m http.server 8080
```

Luego abre http://localhost:8080 en el navegador.

## Dónde se guardan los datos

En el navegador de cada dispositivo (localStorage). Usa
**Exportar copia de seguridad** en el menú para guardar un respaldo.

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
