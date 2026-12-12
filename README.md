# Chronos

App para organizar proyectos, tareas y agenda. Funciona en PC y celular (PWA).

## Archivos

| Archivo | Para qué sirve |
|---|---|
| `index.html` | La estructura de la pantalla: menú, lista y ventanas |
| `css/styles.css` | El diseño: colores, tamaños y la versión para celular |
| `js/app.js` | La lógica: guardar tareas, dibujar las vistas, la agenda |
| `manifest.json` | Hace que la app se pueda instalar con su nombre e ícono |
| `sw.js` | Permite que la app abra sin internet |
| `icons/icon.svg` | El ícono |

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
