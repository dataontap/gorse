import type { HelpArticle, HelpCategory } from "./routes-help-articles";

export const oxioSupportCategories: HelpCategory[] = [
  { id: "cat-5", slug: "getting-started", name: { en: "Getting Started", es: "Primeros Pasos" }, icon: "rocket", articleCount: 7, order: 5 },
  { id: "cat-6", slug: "troubleshooting", name: { en: "Troubleshooting", es: "Solución de Problemas" }, icon: "wrench", articleCount: 10, order: 6 },
  { id: "cat-7", slug: "additional-info", name: { en: "Additional Information", es: "Información Adicional" }, icon: "info", articleCount: 13, order: 7 },
  { id: "cat-8", slug: "esim", name: { en: "Getting Started with eSIM", es: "Primeros Pasos con eSIM" }, icon: "wifi", articleCount: 9, order: 8 }
];

export const oxioSupportArticles: HelpArticle[] = [
  {
    id: "ha-8",
    slug: "how-to-activate-my-sim",
    category: "Getting Started",
    categorySlug: "getting-started",
    categoryIcon: "rocket",
    title: { en: "How to Activate my SIM?", es: "¿Cómo Activar mi SIM?" },
    summary: { en: "Simple steps to set up and activate your new SIM card", es: "Pasos sencillos para configurar y activar tu nueva tarjeta SIM" },
    content: {
      en: `## SIM Setup

If your SIM is brand new and hasn't been activated, you'll need to insert the SIM on an unlocked phone for it to work. The process is very simple:

1. It's recommended that you turn on Airplane Mode before you open the SIM tray.
2. Once the SIM tray is open, place the SIM and deactivate Airplane Mode.
3. You'll receive a text message with your new phone number. You'll be able to access your mobile app with this phone number.
4. The SIM cards won't need any physical modifications for them to work. These cards already have the necessary size that allows them to perfectly fit on any device.
5. It's important to keep in mind that the chip integrated on the SIM cards is sensitive to damage due to scratches, heat, and water, so it's necessary to be careful with the SIM.

Once the SIM has been fully activated, your phone should be able to automatically connect to the network.`,
      es: `## Configuración de SIM

Si tu SIM es nueva y no ha sido activada, necesitarás insertarla en un teléfono desbloqueado para que funcione. El proceso es muy sencillo:

1. Se recomienda activar el Modo Avión antes de abrir la bandeja del SIM.
2. Una vez abierta la bandeja, coloca el SIM y desactiva el Modo Avión.
3. Recibirás un mensaje de texto con tu nuevo número de teléfono.
4. Las tarjetas SIM no necesitan modificaciones físicas para funcionar.
5. Es importante tener en cuenta que el chip integrado en las tarjetas SIM es sensible a daños por rayones, calor y agua.

Una vez que el SIM haya sido completamente activado, tu teléfono debería conectarse automáticamente a la red.`
    },
    status: "published",
    order: 1,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9141367-how-to-activate-my-sim", es: "https://support.oxio.com/es/articles/9141367-how-to-activate-my-sim" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-9",
    slug: "sim-card-compatibility-check",
    category: "Getting Started",
    categorySlug: "getting-started",
    categoryIcon: "rocket",
    title: { en: "Is My Phone Compatible with a SIM Card?", es: "¿Es mi teléfono compatible con una tarjeta SIM?" },
    summary: { en: "Discover how to check if your phone or device is compatible", es: "Descubre cómo verificar si tu teléfono o dispositivo es compatible" },
    content: {
      en: `## Check SIM Card Compatibility

For an optimized connectivity experience, it's recommended to use smartphones purchased within the last 5 years, as they are more likely to offer enhanced compatibility with all networks due to VoLTE (Voice over LTE) mode.

### Steps to Check Compatibility

1. **Consult the User Manual** - Your phone's user manual typically provides information about SIM card compatibility.
2. **Check Phone Specifications Online** - Visit the manufacturer's website or search online for your phone's specifications.
3. **Inspect the SIM Tray** - Different phones have different sizes of SIM card slots (nano, micro, or standard).
4. **Contact your Carrier** - Reach out to your mobile carrier's customer service with your phone's model number.
5. **Use Online Compatibility Checkers** - Some websites offer tools to check phone compatibility.
6. **Visit a Retail Store** - They may allow you to test your SIM card.

> It's crucial to ensure that your phone is unlocked. An unlocked phone allows you to use SIM cards from any carrier.`,
      es: `## Verificar Compatibilidad de SIM

Para una experiencia de conectividad óptima, se recomienda usar teléfonos comprados en los últimos 5 años, ya que tienen mayor compatibilidad con todas las redes gracias al modo VoLTE.

### Pasos para Verificar Compatibilidad

1. **Consulta el Manual del Usuario** - Generalmente incluye información sobre compatibilidad de SIM.
2. **Revisa las Especificaciones en Línea** - Visita el sitio web del fabricante.
3. **Inspecciona la Bandeja del SIM** - Diferentes teléfonos tienen diferentes tamaños de ranura.
4. **Contacta a tu Operador** - Comunícate con el servicio al cliente con el modelo de tu teléfono.
5. **Usa Herramientas de Compatibilidad** - Algunos sitios web ofrecen verificadores.
6. **Visita una Tienda** - Pueden permitirte probar tu tarjeta SIM.

> Es crucial asegurarte de que tu teléfono esté desbloqueado.`
    },
    status: "published",
    order: 2,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9141392-is-my-phone-or-device-compatible-with-a-sim-card-discover-how-to-check-compatibility", es: "https://support.oxio.com/es/articles/9141392-is-my-phone-or-device-compatible-with-a-sim-card-discover-how-to-check-compatibility" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-10",
    slug: "easy-steps-top-up",
    category: "Getting Started",
    categorySlug: "getting-started",
    categoryIcon: "rocket",
    title: { en: "Easy Steps to Perform a Top-Up", es: "Pasos Sencillos para Realizar una Recarga" },
    summary: { en: "How to recharge your account using the app or browser", es: "Cómo recargar tu cuenta usando la app o el navegador" },
    content: {
      en: `## Top-Up Options

**Option 1: Using Your App**

1. Open your mobile app and navigate to the "recharge" option at the bottom of your screen.
2. Select the data plan that suits your needs.
3. Choose your preferred payment method.
4. Complete the payment process to activate your selected plan.

**Option 2: Using Your Phone's Browser**

1. Launch the browser on your device.
2. Enter your 10-digit phone number.
3. Browse and select the desired data plan.
4. Proceed to choose your preferred payment method.
5. Finalize the payment to activate your chosen plan.`,
      es: `## Opciones de Recarga

**Opción 1: Usando tu App**

1. Abre tu app móvil y navega a la opción "recargar" en la parte inferior de tu pantalla.
2. Selecciona el plan de datos que se adapte a tus necesidades.
3. Elige tu método de pago preferido.
4. Completa el proceso de pago para activar tu plan seleccionado.

**Opción 2: Usando el Navegador de tu Teléfono**

1. Abre el navegador en tu dispositivo.
2. Ingresa tu número de teléfono de 10 dígitos.
3. Selecciona el plan de datos deseado.
4. Elige tu método de pago preferido.
5. Finaliza el pago para activar tu plan.`
    },
    status: "published",
    order: 3,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9141403-easy-steps-to-perform-a-top-up-on-your-account", es: "https://support.oxio.com/es/articles/9141403-easy-steps-to-perform-a-top-up-on-your-account" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-11",
    slug: "how-to-port-retain-phone-number",
    category: "Getting Started",
    categorySlug: "getting-started",
    categoryIcon: "rocket",
    title: { en: "How to Port/Retain Your Phone Number", es: "Cómo Portar/Retener tu Número de Teléfono" },
    summary: { en: "Step-by-step guide for number portability between carriers", es: "Guía paso a paso para portabilidad numérica entre operadores" },
    content: {
      en: `## Number Portability

Number portability empowers you to switch network providers while retaining your existing phone number.

### Steps

1. **Acquire a PIN Code** - Dial 051 or send a text message containing the word "NIP" to the same number. You'll receive a unique code.
2. **Submit Your Request through the Application** - Launch your application and opt for the "Request Portability" feature.
3. **Input the following details:**
   - The NIP obtained by contacting 051
   - Your CURP (required for fraud prevention)
   - The phone number you wish to port
   - The phone number linked to your new SIM card

### Important Considerations

- If you're under contract, verify any early cancellation fees.
- Some companies may withhold phone lines despite the absence of outstanding debts.
- Once the porting process commences, within 24-48 hours the transfer will finalize.`,
      es: `## Portabilidad Numérica

La portabilidad numérica te permite cambiar de proveedor de red mientras conservas tu número de teléfono existente.

### Pasos

1. **Obtén un Código NIP** - Marca 051 o envía un mensaje de texto con la palabra "NIP". Recibirás un código único.
2. **Envía tu Solicitud a través de la Aplicación** - Abre la aplicación y selecciona "Solicitar Portabilidad".
3. **Ingresa los siguientes datos:**
   - El NIP obtenido al contactar 051
   - Tu CURP (requerido para prevención de fraude)
   - El número de teléfono que deseas portar
   - El número de teléfono vinculado a tu nueva SIM

### Consideraciones Importantes

- Si tienes un contrato, verifica las penalizaciones por cancelación anticipada.
- Una vez que comience el proceso de portabilidad, la transferencia se completará en 24-48 horas.`
    },
    status: "published",
    order: 4,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9141410-step-by-step-guide-how-to-port-retain-your-phone-number", es: "https://support.oxio.com/es/articles/9141410-step-by-step-guide-how-to-port-retain-your-phone-number" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-12",
    slug: "apn-settings-android",
    category: "Getting Started",
    categorySlug: "getting-started",
    categoryIcon: "rocket",
    title: { en: "APN Settings for Android Devices", es: "Configuración APN para Dispositivos Android" },
    summary: { en: "Comprehensive guide for configuring APN settings on Android", es: "Guía completa para configurar los ajustes APN en Android" },
    content: {
      en: `## APN Configuration for Android

If you're experiencing data navigation issues on your Android device, you may need to configure the APN (Access Point Name) settings manually.

### Steps to Configure APN

1. Go to **Settings** > **Connections** > **Mobile Networks** > **Access Point Names**
2. Tap the **+** icon to add a new APN
3. Enter the following settings:
   - **Name:** Dot
   - **APN:** internet
   - **MCC:** (your country code)
   - **MNC:** (your network code)
4. Save the settings and select the new APN
5. Restart your device

> If you continue to experience issues after configuring the APN, try toggling Airplane Mode on and off, or restart your device.`,
      es: `## Configuración APN para Android

Si estás experimentando problemas de navegación de datos en tu dispositivo Android, puede que necesites configurar los ajustes APN manualmente.

### Pasos para Configurar APN

1. Ve a **Configuración** > **Conexiones** > **Redes Móviles** > **Nombres de Puntos de Acceso**
2. Toca el ícono **+** para agregar un nuevo APN
3. Ingresa los siguientes ajustes:
   - **Nombre:** Dot
   - **APN:** internet
4. Guarda los ajustes y selecciona el nuevo APN
5. Reinicia tu dispositivo

> Si continúas con problemas después de configurar el APN, intenta activar y desactivar el Modo Avión.`
    },
    status: "published",
    order: 5,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9141692-optimal-apn-settings-for-android-devices-a-comprehensive-guide", es: "https://support.oxio.com/es/articles/9141692-optimal-apn-settings-for-android-devices-a-comprehensive-guide" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-13",
    slug: "apn-settings-ios",
    category: "Getting Started",
    categorySlug: "getting-started",
    categoryIcon: "rocket",
    title: { en: "APN Settings for iOS Devices", es: "Configuración APN para Dispositivos iOS" },
    summary: { en: "Comprehensive guide for configuring APN settings on iPhone", es: "Guía completa para configurar los ajustes APN en iPhone" },
    content: {
      en: `## APN Configuration for iOS

If you're experiencing data navigation issues on your iOS device, follow these steps to configure the APN settings.

### Steps to Configure APN

1. Go to **Settings** > **Cellular** > **Cellular Data Network**
2. In the **Cellular Data** section, enter:
   - **APN:** internet
3. In the **LTE Setup** section, enter:
   - **APN:** internet
4. Go back to the main cellular settings
5. Toggle **Cellular Data** off and back on
6. Restart your device

> Note: iOS devices usually configure APN settings automatically. Manual configuration is only needed if you experience connectivity issues.`,
      es: `## Configuración APN para iOS

Si estás experimentando problemas de navegación en tu dispositivo iOS, sigue estos pasos para configurar los ajustes APN.

### Pasos para Configurar APN

1. Ve a **Configuración** > **Datos Celulares** > **Red de Datos Celulares**
2. En la sección **Datos Celulares**, ingresa:
   - **APN:** internet
3. En la sección **Configuración LTE**, ingresa:
   - **APN:** internet
4. Regresa a los ajustes celulares principales
5. Desactiva y vuelve a activar **Datos Celulares**
6. Reinicia tu dispositivo

> Nota: Los dispositivos iOS generalmente configuran los ajustes APN automáticamente.`
    },
    status: "published",
    order: 6,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9141710-optimal-apn-settings-for-ios-devices-a-comprehensive-guide", es: "https://support.oxio.com/es/articles/9141710-optimal-apn-settings-for-ios-devices-a-comprehensive-guide" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-14",
    slug: "sharing-mobile-data",
    category: "Getting Started",
    categorySlug: "getting-started",
    categoryIcon: "rocket",
    title: { en: "Sharing Mobile Data with Other Devices", es: "Compartir Datos Móviles con Otros Dispositivos" },
    summary: { en: "Step-by-step guide for using your phone as a hotspot", es: "Guía paso a paso para usar tu teléfono como punto de acceso" },
    content: {
      en: `## Mobile Hotspot Setup

You can share your mobile data connection with other devices using the hotspot feature.

### For Android

1. Go to **Settings** > **Connections** > **Mobile Hotspot and Tethering**
2. Toggle **Mobile Hotspot** on
3. Set a network name and password
4. Connect your other devices to the hotspot

### For iOS

1. Go to **Settings** > **Personal Hotspot**
2. Toggle **Allow Others to Join** on
3. Note the Wi-Fi password displayed
4. Connect your other devices using the password

> Keep in mind that sharing data via hotspot will consume your data plan allowance. Monitor your usage to avoid running out of data.`,
      es: `## Configuración de Punto de Acceso

Puedes compartir tu conexión de datos móviles con otros dispositivos usando la función de punto de acceso.

### Para Android

1. Ve a **Configuración** > **Conexiones** > **Punto de Acceso Móvil**
2. Activa **Punto de Acceso Móvil**
3. Configura un nombre de red y contraseña
4. Conecta tus otros dispositivos al punto de acceso

### Para iOS

1. Ve a **Configuración** > **Punto de Acceso Personal**
2. Activa **Permitir a Otros Conectarse**
3. Anota la contraseña Wi-Fi mostrada
4. Conecta tus otros dispositivos con la contraseña

> Ten en cuenta que compartir datos por punto de acceso consumirá tu plan de datos.`
    },
    status: "published",
    order: 7,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9141717-step-by-step-guide-sharing-mobile-data-with-other-devices", es: "https://support.oxio.com/es/articles/9141717-step-by-step-guide-sharing-mobile-data-with-other-devices" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-15",
    slug: "service-unavailable",
    category: "Troubleshooting",
    categorySlug: "troubleshooting",
    categoryIcon: "wrench",
    title: { en: "Why Is My Service Unavailable?", es: "¿Por Qué No Está Disponible Mi Servicio?" },
    summary: { en: "Understanding and resolving connectivity issues", es: "Entendiendo y resolviendo problemas de conectividad" },
    content: {
      en: `## Service Unavailable Checklist

If you're experiencing service interruptions, here's a checklist to help:

1. **Compatible Phone** - Ensure your phone is compatible with the network or unlocked
2. **SIM Card** - Verify the SIM card is correctly inserted
3. **Service Status** - Check if your phone line is active
4. **Data Availability** - Confirm you have available data on your plan
5. **Network Connection** - Make sure you're connected to the network
6. **Airplane Mode** - Turn off Airplane mode
7. **Roaming** - Ensure you're in an area with adequate coverage
8. **Signal Strength** - Check signal bars on your phone
9. **Mobile Data** - Turn on mobile data in settings
10. **Restart Your Device** - Try restarting your phone

### Additional Steps

- Check if the SIM card is dirty or damaged
- Perform tests with the SIM card to determine if it's functional
- Test the SIM card on another compatible device to rule out device-specific issues`,
      es: `## Lista de Verificación de Servicio No Disponible

Si estás experimentando interrupciones del servicio, aquí hay una lista de verificación:

1. **Teléfono Compatible** - Asegúrate de que tu teléfono sea compatible o esté desbloqueado
2. **Tarjeta SIM** - Verifica que la SIM esté correctamente insertada
3. **Estado del Servicio** - Verifica que tu línea esté activa
4. **Datos Disponibles** - Confirma que tienes datos disponibles en tu plan
5. **Conexión de Red** - Asegúrate de estar conectado a la red
6. **Modo Avión** - Desactiva el Modo Avión
7. **Cobertura** - Asegúrate de estar en una zona con cobertura adecuada
8. **Señal** - Verifica las barras de señal en tu teléfono
9. **Datos Móviles** - Activa los datos móviles en la configuración
10. **Reinicia tu Dispositivo** - Intenta reiniciar tu teléfono`
    },
    status: "published",
    order: 1,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9142408-why-is-my-service-unavailable", es: "https://support.oxio.com/es/articles/9142408-why-is-my-service-unavailable" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-16",
    slug: "data-allowance-exhausted",
    category: "Troubleshooting",
    categorySlug: "troubleshooting",
    categoryIcon: "wrench",
    title: { en: "What Happens When I Exhaust My Data?", es: "¿Qué Pasa Cuando Agoto Mis Datos?" },
    summary: { en: "Managing your data usage and preventing connectivity issues", es: "Administrando tu uso de datos y previniendo problemas de conectividad" },
    content: {
      en: `## Data Allowance

When you exhaust your data allowance, your internet connectivity may be affected.

### What Happens

- Your data speed may be reduced (throttled)
- Some services may become unavailable
- You will need to top up or wait for your plan to renew

### How to Manage Data Usage

1. **Monitor your usage** through the mobile app
2. **Set data alerts** to be notified before running out
3. **Connect to Wi-Fi** whenever possible
4. **Restrict background data** for apps you don't use frequently
5. **Top up your plan** if you need more data immediately`,
      es: `## Límite de Datos

Cuando agotas tu límite de datos, tu conectividad a internet puede verse afectada.

### Qué Sucede

- Tu velocidad de datos puede ser reducida
- Algunos servicios pueden dejar de estar disponibles
- Necesitarás recargar o esperar a que se renueve tu plan

### Cómo Administrar el Uso de Datos

1. **Monitorea tu uso** a través de la app móvil
2. **Configura alertas de datos** para ser notificado antes de quedarte sin datos
3. **Conéctate a Wi-Fi** siempre que sea posible
4. **Restringe datos en segundo plano** para apps que no uses frecuentemente
5. **Recarga tu plan** si necesitas más datos inmediatamente`
    },
    status: "published",
    order: 2,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9142509-what-happens-when-i-exhaust-my-data-allowance", es: "https://support.oxio.com/es/articles/9142509-what-happens-when-i-exhaust-my-data-allowance" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-17",
    slug: "call-connectivity-issues",
    category: "Troubleshooting",
    categorySlug: "troubleshooting",
    categoryIcon: "wrench",
    title: { en: "Troubleshooting Call Connectivity Issues", es: "Solución de Problemas de Conectividad de Llamadas" },
    summary: { en: "Quick fixes and solutions for making or receiving calls", es: "Soluciones rápidas para hacer o recibir llamadas" },
    content: {
      en: `## Call Connectivity Troubleshooting

### 1. Check Your Plan and Available Minutes

Ensure that your plan is active and you have sufficient available minutes.

### 2. Verify Phone Settings

If you're having issues with calls, review these settings:

- **Roaming:**
  - Android: Settings > Connections > Mobile Networks > Roaming
  - iOS: Settings > Cellular > Cellular Data Options > Roaming

- **Network Mode:** Ensure your phone is set to 4G or LTE

- **Network Operators:** Confirm "Select automatically" is enabled

- **VoLTE:** Check if VoLTE, 4G, or LTE Mode is activated

- **Mobile Data:** Ensure mobile data is enabled

- **APN:** Verify APN settings are configured correctly

- **Coverage:** Keep in mind that service availability depends on your location`,
      es: `## Solución de Problemas de Llamadas

### 1. Verifica tu Plan y Minutos Disponibles

Asegúrate de que tu plan esté activo y tengas suficientes minutos disponibles.

### 2. Verifica la Configuración del Teléfono

Si tienes problemas con las llamadas, revisa estos ajustes:

- **Roaming:**
  - Android: Configuración > Conexiones > Redes Móviles > Roaming
  - iOS: Configuración > Datos Celulares > Opciones de Datos > Roaming

- **Modo de Red:** Asegúrate de que tu teléfono esté en 4G o LTE

- **Operadores de Red:** Confirma que "Seleccionar automáticamente" esté habilitado

- **VoLTE:** Verifica si VoLTE está activado

- **Datos Móviles:** Asegúrate de que los datos móviles estén habilitados

- **APN:** Verifica que los ajustes APN estén correctamente configurados`
    },
    status: "published",
    order: 3,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9142520-troubleshooting-call-connectivity-issues", es: "https://support.oxio.com/es/articles/9142520-troubleshooting-call-connectivity-issues" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-18",
    slug: "mobile-data-browsing-issues",
    category: "Troubleshooting",
    categorySlug: "troubleshooting",
    categoryIcon: "wrench",
    title: { en: "Troubleshooting Mobile Data Browsing Issues", es: "Solución de Problemas de Navegación de Datos Móviles" },
    summary: { en: "Quick solutions for mobile data browsing problems", es: "Soluciones rápidas para problemas de navegación de datos" },
    content: {
      en: `## Mobile Data Troubleshooting

If you're unable to browse the internet on your mobile device, try these solutions:

1. **Check your data plan** - Ensure you have an active plan with available data
2. **Toggle mobile data** - Turn mobile data off and back on
3. **Check APN settings** - Verify your Access Point Name settings are correct
4. **Toggle Airplane Mode** - Turn Airplane Mode on for 30 seconds, then off
5. **Restart your device** - A simple restart can fix many connectivity issues
6. **Check network mode** - Ensure your phone is set to 4G/LTE
7. **Reset network settings** - As a last resort, reset all network settings

> If none of these solutions work, contact customer support for further assistance.`,
      es: `## Solución de Problemas de Datos Móviles

Si no puedes navegar por internet en tu dispositivo móvil, prueba estas soluciones:

1. **Verifica tu plan de datos** - Asegúrate de tener un plan activo con datos disponibles
2. **Activa/desactiva datos móviles** - Desactiva y vuelve a activar los datos móviles
3. **Verifica los ajustes APN** - Comprueba que tu configuración APN sea correcta
4. **Activa/desactiva Modo Avión** - Activa el Modo Avión por 30 segundos, luego desactívalo
5. **Reinicia tu dispositivo** - Un simple reinicio puede resolver muchos problemas
6. **Verifica el modo de red** - Asegúrate de que tu teléfono esté en 4G/LTE
7. **Restablece los ajustes de red** - Como último recurso, restablece todos los ajustes de red`
    },
    status: "published",
    order: 4,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9142544-troubleshooting-mobile-data-browsing-issues", es: "https://support.oxio.com/es/articles/9142544-troubleshooting-mobile-data-browsing-issues" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-19",
    slug: "sms-issues",
    category: "Troubleshooting",
    categorySlug: "troubleshooting",
    categoryIcon: "wrench",
    title: { en: "Troubleshooting SMS Issues", es: "Solución de Problemas de SMS" },
    summary: { en: "Quick solutions for incoming or outgoing SMS problems", es: "Soluciones rápidas para problemas de SMS entrantes o salientes" },
    content: {
      en: `## SMS Troubleshooting

If you're having trouble sending or receiving text messages:

1. **Check your plan** - Ensure your plan includes SMS service
2. **Verify signal** - Make sure you have adequate signal strength
3. **Check message center number** - Verify the SMS center number in your settings
4. **Clear messaging app cache** - Clear the cache of your messaging app
5. **Restart your device** - Try restarting your phone
6. **Check blocked numbers** - Ensure the contact isn't blocked
7. **Try a different messaging app** - Test with another SMS app

> If issues persist, contact customer support for further assistance.`,
      es: `## Solución de Problemas de SMS

Si tienes problemas para enviar o recibir mensajes de texto:

1. **Verifica tu plan** - Asegúrate de que tu plan incluya servicio de SMS
2. **Verifica la señal** - Asegúrate de tener señal adecuada
3. **Verifica el número del centro de mensajes** - Comprueba el número del centro SMS
4. **Limpia la caché de la app de mensajes** - Limpia la caché de tu app de mensajería
5. **Reinicia tu dispositivo** - Intenta reiniciar tu teléfono
6. **Verifica números bloqueados** - Asegúrate de que el contacto no esté bloqueado
7. **Prueba otra app de mensajes** - Prueba con otra app de SMS`
    },
    status: "published",
    order: 5,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9142563-troubleshooting-issues-with-incoming-or-outgoing-sms-messages", es: "https://support.oxio.com/es/articles/9142563-troubleshooting-issues-with-incoming-or-outgoing-sms-messages" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-20",
    slug: "data-exhausted-sooner",
    category: "Troubleshooting",
    categorySlug: "troubleshooting",
    categoryIcon: "wrench",
    title: { en: "Exhausted Data Sooner Than Anticipated", es: "Datos Agotados Antes de lo Esperado" },
    summary: { en: "Understanding and addressing unexpected data depletion", es: "Entendiendo y abordando el agotamiento inesperado de datos" },
    content: {
      en: `## Unexpected Data Usage

If your data is running out faster than expected, consider these factors:

### Common Causes

- **Background app refresh** - Apps updating in the background
- **Automatic updates** - App and system updates consuming data
- **Streaming services** - Video and music streaming use significant data
- **Cloud syncing** - Photos and files syncing to cloud services
- **Social media** - Auto-playing videos consume large amounts of data

### Solutions

1. **Disable background app refresh** for non-essential apps
2. **Set app updates to Wi-Fi only**
3. **Reduce streaming quality** when on mobile data
4. **Disable auto-play** for social media videos
5. **Monitor data usage** regularly through your device settings or app`,
      es: `## Uso Inesperado de Datos

Si tus datos se agotan más rápido de lo esperado, considera estos factores:

### Causas Comunes

- **Actualización de apps en segundo plano** - Apps actualizándose en el fondo
- **Actualizaciones automáticas** - Actualizaciones del sistema consumiendo datos
- **Servicios de streaming** - Video y música usan datos significativos
- **Sincronización en la nube** - Fotos y archivos sincronizándose
- **Redes sociales** - Videos de reproducción automática consumen muchos datos

### Soluciones

1. **Desactiva la actualización de apps en segundo plano**
2. **Configura actualizaciones solo por Wi-Fi**
3. **Reduce la calidad de streaming** cuando uses datos móviles
4. **Desactiva la reproducción automática** de videos
5. **Monitorea el uso de datos** regularmente`
    },
    status: "published",
    order: 6,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9142571-exhausted-data-sooner-than-anticipated", es: "https://support.oxio.com/es/articles/9142571-exhausted-data-sooner-than-anticipated" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-21",
    slug: "no-welcome-text",
    category: "Troubleshooting",
    categorySlug: "troubleshooting",
    categoryIcon: "wrench",
    title: { en: "I Haven't Received a Welcome Text Message", es: "No He Recibido un Mensaje de Bienvenida" },
    summary: { en: "Troubleshooting missing welcome messages after activation", es: "Solución para mensajes de bienvenida faltantes después de la activación" },
    content: {
      en: `## Missing Welcome Message

If you haven't received a welcome text message after activating your SIM:

1. **Wait a few minutes** - The message may take up to 15 minutes to arrive
2. **Check signal** - Ensure you have network connectivity
3. **Restart your device** - Turn your phone off and back on
4. **Check spam/blocked messages** - The message may have been filtered
5. **Verify SIM insertion** - Remove and reinsert the SIM card
6. **Toggle Airplane Mode** - Turn it on for 30 seconds, then off

> If you still haven't received the welcome message after trying these steps, contact customer support.`,
      es: `## Mensaje de Bienvenida Faltante

Si no has recibido un mensaje de bienvenida después de activar tu SIM:

1. **Espera unos minutos** - El mensaje puede tardar hasta 15 minutos
2. **Verifica la señal** - Asegúrate de tener conectividad
3. **Reinicia tu dispositivo** - Apaga y enciende tu teléfono
4. **Verifica mensajes bloqueados** - El mensaje pudo haber sido filtrado
5. **Verifica la inserción del SIM** - Retira y reinserta la tarjeta SIM
6. **Activa/desactiva Modo Avión** - Actívalo 30 segundos, luego desactívalo

> Si aún no has recibido el mensaje, contacta al soporte al cliente.`
    },
    status: "published",
    order: 7,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9142583-i-haven-t-received-a-welcome-text-message-what-should-i-do", es: "https://support.oxio.com/es/articles/9142583-i-haven-t-received-a-welcome-text-message-what-should-i-do" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-22",
    slug: "missing-topup-confirmation",
    category: "Troubleshooting",
    categorySlug: "troubleshooting",
    categoryIcon: "wrench",
    title: { en: "Missing Confirmation SMS After Top-Up", es: "SMS de Confirmación Faltante Después de Recarga" },
    summary: { en: "Troubleshooting absent top-up confirmation messages", es: "Solución para mensajes de confirmación de recarga faltantes" },
    content: {
      en: `## Missing Top-Up Confirmation

If you haven't received a confirmation SMS after performing a top-up:

1. **Check your payment** - Verify the payment was processed successfully
2. **Wait a few minutes** - Confirmation may take a few minutes
3. **Check your balance** - Open the app to see if the top-up was applied
4. **Restart your device** - Try restarting your phone
5. **Check blocked messages** - Ensure system messages aren't blocked

> If your payment was processed but the top-up wasn't applied, contact customer support with your payment receipt.`,
      es: `## Confirmación de Recarga Faltante

Si no has recibido un SMS de confirmación después de realizar una recarga:

1. **Verifica tu pago** - Comprueba que el pago se procesó correctamente
2. **Espera unos minutos** - La confirmación puede tardar unos minutos
3. **Verifica tu saldo** - Abre la app para ver si se aplicó la recarga
4. **Reinicia tu dispositivo** - Intenta reiniciar tu teléfono
5. **Verifica mensajes bloqueados** - Asegúrate de que los mensajes del sistema no estén bloqueados

> Si tu pago fue procesado pero la recarga no se aplicó, contacta al soporte con tu recibo de pago.`
    },
    status: "published",
    order: 8,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9142586-missing-confirmation-sms-after-top-up-what-to-do", es: "https://support.oxio.com/es/articles/9142586-missing-confirmation-sms-after-top-up-what-to-do" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-23",
    slug: "app-installation-issues",
    category: "Troubleshooting",
    categorySlug: "troubleshooting",
    categoryIcon: "wrench",
    title: { en: "Troubleshooting App Installation Issues", es: "Solución de Problemas de Instalación de App" },
    summary: { en: "Solutions for resolving difficulties with app installation", es: "Soluciones para resolver problemas con la instalación de la app" },
    content: {
      en: `## App Installation Troubleshooting

If you're having trouble installing the mobile app:

1. **Check storage space** - Ensure your device has sufficient storage
2. **Check internet connection** - A stable connection is required
3. **Update your OS** - Make sure your device software is up to date
4. **Clear app store cache** - Clear the cache of Google Play Store or App Store
5. **Restart your device** - Try restarting your phone
6. **Check compatibility** - Ensure your device meets minimum requirements

### Minimum Requirements

- **Android:** Version 8.0 or higher
- **iOS:** Version 14.0 or higher`,
      es: `## Solución de Problemas de Instalación

Si tienes problemas para instalar la app móvil:

1. **Verifica el espacio de almacenamiento** - Asegúrate de tener suficiente espacio
2. **Verifica la conexión a internet** - Se requiere una conexión estable
3. **Actualiza tu sistema operativo** - Asegúrate de que tu software esté actualizado
4. **Limpia la caché de la tienda de apps** - Limpia la caché de Google Play o App Store
5. **Reinicia tu dispositivo** - Intenta reiniciar tu teléfono
6. **Verifica la compatibilidad** - Asegúrate de cumplir los requisitos mínimos

### Requisitos Mínimos

- **Android:** Versión 8.0 o superior
- **iOS:** Versión 14.0 o superior`
    },
    status: "published",
    order: 9,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9142607-troubleshooting-app-installation-issues", es: "https://support.oxio.com/es/articles/9142607-troubleshooting-app-installation-issues" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-24",
    slug: "cancellation-of-service",
    category: "Troubleshooting",
    categorySlug: "troubleshooting",
    categoryIcon: "wrench",
    title: { en: "Cancellation of Service", es: "Cancelación del Servicio" },
    summary: { en: "Guidelines for cancelling your service and steps to take", es: "Guía para cancelar tu servicio y los pasos a seguir" },
    content: {
      en: `## Service Cancellation

You can cancel your service at any time. Here's what you need to know:

### How to Cancel

1. **Contact customer support** via email or phone
2. **Provide your account details** for verification
3. **Confirm cancellation** - Your service will remain active until the end of your current billing period

### Important Information

- There are no early termination fees for prepaid plans
- Your phone number may be available for porting to another carrier
- Any remaining balance or data will expire at the end of the current period
- You won't be charged after cancellation

> If you wish to keep your phone number, make sure to initiate a port-out request before cancelling.`,
      es: `## Cancelación del Servicio

Puedes cancelar tu servicio en cualquier momento. Esto es lo que necesitas saber:

### Cómo Cancelar

1. **Contacta al soporte** por correo electrónico o teléfono
2. **Proporciona los datos de tu cuenta** para verificación
3. **Confirma la cancelación** - Tu servicio permanecerá activo hasta el final del periodo actual

### Información Importante

- No hay cargos por cancelación anticipada en planes prepagados
- Tu número puede estar disponible para portar a otro operador
- Cualquier saldo restante expirará al final del periodo actual
- No se te cobrará después de la cancelación

> Si deseas conservar tu número, asegúrate de iniciar una solicitud de portabilidad antes de cancelar.`
    },
    status: "published",
    order: 10,
    channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9142609-cancellation-of-service-can-i-cancel-and-how", es: "https://support.oxio.com/es/articles/9142609-cancellation-of-service-can-i-cancel-and-how" },
    updatedAt: "2025-01-15T00:00:00Z",
    createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-25", slug: "locked-phone-symptoms", category: "Additional Information", categorySlug: "additional-info", categoryIcon: "info",
    title: { en: "Identifying Symptoms of a Locked Phone", es: "Identificación de Síntomas de un Teléfono Bloqueado" },
    summary: { en: "Recognizing signs that your phone may be locked", es: "Reconociendo señales de que tu teléfono puede estar bloqueado" },
    content: { en: `## Locked Phone Signs\n\nIf you suspect your phone is blocked:\n\n1. **Locked Message Upon SIM Insertion:**\n   - "NCK code required to unlock SIM"\n   - "Unblock PIN for SIM card carrier"\n   - "Network PIN for blocked SIM"\n\n2. **Verify with Another Device** - Try inserting the same SIM card into another device.\n\n### How to Unlock Your Device\n\n- Contact your carrier and request an unlocking code\n- Ensure your phone is not under contract\n- You'll need your IMEI number (dial *#06# to find it)\n\n> If your phone is reported as lost or stolen, refer to the Federal Institute of Communications for guidance.`, es: `## Señales de Teléfono Bloqueado\n\nSi sospechas que tu teléfono está bloqueado:\n\n1. **Mensaje de Bloqueo al Insertar SIM:**\n   - "Se requiere código NCK para desbloquear SIM"\n   - "PIN de desbloqueo para SIM del operador"\n\n2. **Verifica con Otro Dispositivo** - Prueba insertar la misma SIM en otro dispositivo.\n\n### Cómo Desbloquear tu Dispositivo\n\n- Contacta a tu operador y solicita un código de desbloqueo\n- Asegúrate de que tu teléfono no esté bajo contrato\n- Necesitarás tu número IMEI (marca *#06# para obtenerlo)` },
    status: "published", order: 1, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9142655-identifying-symptoms-of-a-locked-phone", es: "https://support.oxio.com/es/articles/9142655-identifying-symptoms-of-a-locked-phone" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-26", slug: "advantages-installing-app", category: "Additional Information", categorySlug: "additional-info", categoryIcon: "info",
    title: { en: "Advantages of Installing Our App", es: "Ventajas de Instalar Nuestra App" },
    summary: { en: "Discover the benefits of having our app on your device", es: "Descubre los beneficios de tener nuestra app en tu dispositivo" },
    content: { en: `## App Benefits\n\n1. **Easy Account Management** - View your plan details, usage, and balance\n2. **Quick Top-Ups** - Recharge your account in seconds\n3. **Usage Monitoring** - Track your data, call, and SMS usage in real-time\n4. **Plan Management** - Switch or upgrade your plan directly\n5. **Notifications** - Receive important alerts about your account\n6. **Customer Support** - Access support directly from the app\n7. **Number Portability** - Request number porting through the app\n\n> Download the app from the Google Play Store or Apple App Store.`, es: `## Beneficios de la App\n\n1. **Gestión Fácil de Cuenta** - Ve los detalles de tu plan, uso y saldo\n2. **Recargas Rápidas** - Recarga tu cuenta en segundos\n3. **Monitoreo de Uso** - Rastrea tus datos, llamadas y SMS en tiempo real\n4. **Gestión de Plan** - Cambia o mejora tu plan directamente\n5. **Notificaciones** - Recibe alertas importantes sobre tu cuenta\n6. **Soporte** - Accede al soporte directamente desde la app\n7. **Portabilidad** - Solicita la portabilidad numérica desde la app` },
    status: "published", order: 2, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9142663-exploring-the-advantages-of-installing-our-app", es: "https://support.oxio.com/es/articles/9142663-exploring-the-advantages-of-installing-our-app" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-27", slug: "lost-stolen-sim", category: "Additional Information", categorySlug: "additional-info", categoryIcon: "info",
    title: { en: "Dealing with a Lost or Stolen SIM Card", es: "Qué Hacer con un SIM Perdido o Robado" },
    summary: { en: "Guidelines for handling lost or stolen SIM cards", es: "Guía para manejar tarjetas SIM perdidas o robadas" },
    content: { en: `## Lost or Stolen SIM\n\nIf your SIM card has been lost or stolen:\n\n1. **Contact customer support** - Report the loss immediately\n2. **Request SIM suspension** - Ask to temporarily suspend your line\n3. **Get a replacement** - Request a new SIM card with the same number\n4. **Update security** - Change any passwords associated with your account\n\n### Prevention Tips\n\n- Keep your phone secured with a PIN or biometric lock\n- Note your SIM card's serial number\n- Enable remote tracking on your device`, es: `## SIM Perdido o Robado\n\nSi tu tarjeta SIM ha sido perdida o robada:\n\n1. **Contacta al soporte** - Reporta la pérdida inmediatamente\n2. **Solicita suspensión del SIM** - Pide suspender temporalmente tu línea\n3. **Obtén un reemplazo** - Solicita una nueva SIM con el mismo número\n4. **Actualiza la seguridad** - Cambia las contraseñas asociadas a tu cuenta` },
    status: "published", order: 3, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9142670-dealing-with-a-lost-or-stolen-sim-card", es: "https://support.oxio.com/es/articles/9142670-dealing-with-a-lost-or-stolen-sim-card" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-28", slug: "contacting-customer-service", category: "Additional Information", categorySlug: "additional-info", categoryIcon: "info",
    title: { en: "Contacting Customer Service", es: "Contactar al Servicio al Cliente" },
    summary: { en: "How to get in touch with our customer service team", es: "Cómo contactar a nuestro equipo de servicio al cliente" },
    content: { en: `## Contact Us\n\nYou can reach our customer service team through:\n\n1. **Email** - Send your inquiry to our support email\n2. **Phone** - Call our customer service line during business hours\n3. **App** - Use the in-app support feature\n4. **Social Media** - Reach out via our official social media channels\n\n### Tips for Faster Support\n\n- Have your phone number and account details ready\n- Describe your issue clearly\n- Include screenshots if applicable`, es: `## Contáctanos\n\nPuedes comunicarte con nuestro equipo de servicio al cliente a través de:\n\n1. **Correo electrónico** - Envía tu consulta a nuestro email de soporte\n2. **Teléfono** - Llama a nuestra línea de atención al cliente\n3. **App** - Usa la función de soporte en la app\n4. **Redes Sociales** - Comunícate por nuestros canales oficiales` },
    status: "published", order: 4, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9142679-contacting-customer-service-how-to-reach-us", es: "https://support.oxio.com/es/articles/9142679-contacting-customer-service-how-to-reach-us" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-29", slug: "port-out-account-pin-us", category: "Additional Information", categorySlug: "additional-info", categoryIcon: "info",
    title: { en: "Account Number and PIN for Port-Out (US)", es: "Número de Cuenta y PIN para Portabilidad (EE.UU.)" },
    summary: { en: "How to get your account number and PIN for porting out in the US", es: "Cómo obtener tu número de cuenta y PIN para portar en EE.UU." },
    content: { en: `## Port-Out Information (US)\n\nIf you're switching carriers in the US, you can keep your current phone number.\n\n### Getting Your Account Number and PIN\n\n1. **Open the app** or contact customer support\n2. **Navigate to Account Settings** - Find the portability section\n3. **Request your account number** and transfer PIN\n4. **Provide these to your new carrier** to initiate the port\n\n### Important Notes\n\n- The porting process typically takes 1-3 business days\n- Keep your current service active until the port completes\n- Your account number and PIN are different from your phone number`, es: `## Información de Portabilidad (EE.UU.)\n\nSi estás cambiando de operador en EE.UU., puedes conservar tu número.\n\n### Obtener tu Número de Cuenta y PIN\n\n1. **Abre la app** o contacta al soporte\n2. **Navega a Configuración de Cuenta** - Encuentra la sección de portabilidad\n3. **Solicita tu número de cuenta** y PIN de transferencia\n4. **Proporciona estos datos a tu nuevo operador**` },
    status: "published", order: 5, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/12574184-how-do-i-get-an-account-number-and-pin-to-port-out-a-number-in-the-us", es: "https://support.oxio.com/es/articles/12574184-how-do-i-get-an-account-number-and-pin-to-port-out-a-number-in-the-us" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-30", slug: "nip-code-port-mexico", category: "Additional Information", categorySlug: "additional-info", categoryIcon: "info",
    title: { en: "How to Get a NIP Code for Porting in Mexico", es: "Cómo Obtener un Código NIP para Portar en México" },
    summary: { en: "Keep your phone number when switching carriers in Mexico", es: "Conserva tu número al cambiar de operador en México" },
    content: { en: `## NIP Code for Porting (Mexico)\n\n### How to Get Your NIP Code\n\n1. **Dial 051** from your current phone line\n2. **Or send "NIP"** via SMS to 051\n3. **Receive your NIP code** via text message\n4. **Provide the NIP** to your new carrier along with your CURP\n\n### Important Notes\n\n- The NIP code is valid for a limited time\n- You'll need your CURP (identification number)\n- The porting process takes 24-48 hours\n- Keep your current line active until the process completes`, es: `## Código NIP para Portabilidad (México)\n\n### Cómo Obtener tu Código NIP\n\n1. **Marca 051** desde tu línea actual\n2. **O envía "NIP"** por SMS al 051\n3. **Recibe tu código NIP** por mensaje de texto\n4. **Proporciona el NIP** a tu nuevo operador junto con tu CURP\n\n### Notas Importantes\n\n- El código NIP tiene vigencia limitada\n- Necesitarás tu CURP\n- El proceso de portabilidad toma 24-48 horas` },
    status: "published", order: 6, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/12574611-how-do-i-get-a-nip-code-to-port-in-a-number-in-mexico", es: "https://support.oxio.com/es/articles/12574611-how-do-i-get-a-nip-code-to-port-in-a-number-in-mexico" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-31", slug: "port-out-number-us", category: "Additional Information", categorySlug: "additional-info", categoryIcon: "info",
    title: { en: "How to Port Out Your Number (US)", es: "Cómo Portar tu Número (EE.UU.)" },
    summary: { en: "Guide for changing your mobile service carrier in the US", es: "Guía para cambiar de operador móvil en EE.UU." },
    content: { en: `## Porting Out Your Number (US)\n\n### Steps to Port Out\n\n1. **Get your account information** - Account number and transfer PIN\n2. **Contact your new carrier** - Provide them with your porting details\n3. **Keep your current service active** - Don't cancel until the port is complete\n4. **Wait for completion** - Typically 1-3 business days\n\n### What You'll Need\n\n- Your current phone number\n- Account number\n- Transfer PIN\n- Billing address on file\n\n> Do not cancel your current service before the port is complete.`, es: `## Portar tu Número (EE.UU.)\n\n### Pasos para Portar\n\n1. **Obtén tu información de cuenta** - Número de cuenta y PIN de transferencia\n2. **Contacta a tu nuevo operador** - Proporciona los datos de portabilidad\n3. **Mantén tu servicio activo** - No canceles hasta que se complete\n4. **Espera la finalización** - Típicamente 1-3 días hábiles\n\n> No canceles tu servicio actual antes de que se complete la portabilidad.` },
    status: "published", order: 7, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/12574987-how-do-i-port-out-my-number-in-the-us", es: "https://support.oxio.com/es/articles/12574987-how-do-i-port-out-my-number-in-the-us" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-32", slug: "porting-faq-us", category: "Additional Information", categorySlug: "additional-info", categoryIcon: "info",
    title: { en: "Porting FAQ (US)", es: "Preguntas Frecuentes de Portabilidad (EE.UU.)" },
    summary: { en: "Frequently asked questions about porting a number in the US", es: "Preguntas frecuentes sobre portabilidad numérica en EE.UU." },
    content: { en: `## Porting FAQ - United States\n\n### How long does porting take?\nTypically 1-3 business days.\n\n### Will I lose service during the port?\nThere may be a brief interruption when the port completes.\n\n### Can I port any number?\nMost numbers are eligible, including landline and wireless.\n\n### What if my port is rejected?\nCommon reasons include incorrect account information or outstanding balance.\n\n### Do I need to cancel my old service?\nNo, the porting process will automatically close your old account.\n\n### Is there a fee for porting?\nWe don't charge for incoming ports, but your previous carrier may charge early termination fees.`, es: `## Preguntas Frecuentes de Portabilidad - EE.UU.\n\n### ¿Cuánto tarda la portabilidad?\nTípicamente 1-3 días hábiles.\n\n### ¿Perderé el servicio durante la portabilidad?\nPuede haber una breve interrupción cuando se complete.\n\n### ¿Puedo portar cualquier número?\nLa mayoría de los números son elegibles.\n\n### ¿Qué pasa si mi portabilidad es rechazada?\nRazones comunes incluyen información incorrecta o saldo pendiente.\n\n### ¿Hay algún cargo por portabilidad?\nNo cobramos por portabilidades entrantes.` },
    status: "published", order: 8, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/12575065-frequently-asked-questions-about-porting-a-number-in-the-us", es: "https://support.oxio.com/es/articles/12575065-frequently-asked-questions-about-porting-a-number-in-the-us" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-33", slug: "porting-faq-mexico", category: "Additional Information", categorySlug: "additional-info", categoryIcon: "info",
    title: { en: "Porting FAQ (Mexico)", es: "Preguntas Frecuentes de Portabilidad (México)" },
    summary: { en: "Frequently asked questions about porting a number in Mexico", es: "Preguntas frecuentes sobre portabilidad numérica en México" },
    content: { en: `## Porting FAQ - Mexico\n\n### How long does porting take?\nThe process typically takes 24-48 hours.\n\n### What is a NIP code?\nA NIP is a unique code required to authorize the transfer of your number.\n\n### How do I get my NIP?\nDial 051 or send "NIP" via SMS to 051.\n\n### Do I need my CURP?\nYes, your CURP is required for identity verification.\n\n### Can I cancel a port request?\nYou can cancel within the first few hours by contacting support.\n\n### What if my NIP code doesn't work?\nRequest a new NIP code and ensure you're using it within the validity period.`, es: `## Preguntas Frecuentes de Portabilidad - México\n\n### ¿Cuánto tarda la portabilidad?\nEl proceso toma típicamente 24-48 horas.\n\n### ¿Qué es un código NIP?\nEl NIP es un código único requerido para autorizar la transferencia de tu número.\n\n### ¿Cómo obtengo mi NIP?\nMarca 051 o envía "NIP" por SMS al 051.\n\n### ¿Necesito mi CURP?\nSí, tu CURP es necesario para verificación de identidad.` },
    status: "published", order: 9, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/12575072-frequently-asked-questions-about-porting-a-number-in-mexico", es: "https://support.oxio.com/es/articles/12575072-frequently-asked-questions-about-porting-a-number-in-mexico" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-34", slug: "port-out-number-mexico", category: "Additional Information", categorySlug: "additional-info", categoryIcon: "info",
    title: { en: "How to Port Out Your Number (Mexico)", es: "Cómo Portar tu Número (México)" },
    summary: { en: "Guide for changing your mobile service carrier in Mexico", es: "Guía para cambiar de operador móvil en México" },
    content: { en: `## Porting Out Your Number (Mexico)\n\n### Steps to Port Out\n\n1. **Get your NIP code** - Dial 051 or send "NIP" via SMS\n2. **Contact your new carrier** - Provide your NIP code and CURP\n3. **Keep your current line active** - Don't cancel until the port completes\n4. **Wait for completion** - 24-48 hours\n\n### Important Considerations\n\n- Verify any early cancellation fees\n- Keep your current SIM card active during the process\n\n> To transition your number to prepaid mode, contact your provider: Telcel (*111), AT&T (*611), Movistar (*612).`, es: `## Portar tu Número (México)\n\n### Pasos para Portar\n\n1. **Obtén tu código NIP** - Marca 051 o envía "NIP" por SMS\n2. **Contacta a tu nuevo operador** - Proporciona tu NIP y CURP\n3. **Mantén tu línea activa** - No canceles hasta que se complete\n4. **Espera la finalización** - 24-48 horas\n\n> Para pasar tu número a prepago, contacta a tu proveedor: Telcel (*111), AT&T (*611), Movistar (*612).` },
    status: "published", order: 10, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/12575200-how-do-i-port-out-my-number-in-mexico", es: "https://support.oxio.com/es/articles/12575200-how-do-i-port-out-my-number-in-mexico" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-35", slug: "unlimited-plans-explained", category: "Additional Information", categorySlug: "additional-info", categoryIcon: "info",
    title: { en: "How Do Unlimited Service Plans Work?", es: "¿Cómo Funcionan los Planes de Servicio Ilimitado?" },
    summary: { en: "Understanding how unlimited mobile plans actually work", es: "Entendiendo cómo funcionan realmente los planes móviles ilimitados" },
    content: { en: `## Unlimited Plans\n\n### What "Unlimited" Means\n\n- **Unlimited calls and SMS** - Make calls and send texts without limits\n- **Data with Fair Usage Policy** - Speed may be reduced after a threshold\n\n### Fair Usage Policy (FUP)\n\n- After reaching your high-speed limit, speeds are reduced (throttled)\n- Basic browsing and messaging still work at reduced speeds\n- Full speeds restored at the start of your next billing cycle\n\n### Tips\n\n- Connect to Wi-Fi when possible\n- Monitor your usage through the app\n- Consider upgrading if you consistently reach the FUP threshold`, es: `## Planes Ilimitados\n\n### Qué Significa "Ilimitado"\n\n- **Llamadas y SMS ilimitados** - Sin límites en llamadas y mensajes\n- **Datos con Política de Uso Justo** - La velocidad puede reducirse después de un umbral\n\n### Política de Uso Justo (FUP)\n\n- Después de alcanzar tu límite de alta velocidad, las velocidades se reducen\n- La navegación básica sigue funcionando a velocidades reducidas\n- Las velocidades completas se restauran al inicio del siguiente ciclo` },
    status: "published", order: 11, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/12575361-how-do-unlimited-service-plans-work", es: "https://support.oxio.com/es/articles/12575361-how-do-unlimited-service-plans-work" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-36", slug: "throttling-low-speed-data", category: "Additional Information", categorySlug: "additional-info", categoryIcon: "info",
    title: { en: "What is Throttling or Low-Speed Data?", es: "¿Qué es el Throttling o Datos de Baja Velocidad?" },
    summary: { en: "Understanding Fair Usage Policy and data speed reduction", es: "Entendiendo la Política de Uso Justo y la reducción de velocidad" },
    content: { en: `## Throttling Explained\n\n### What is Throttling?\n\nThrottling is the intentional slowing of internet speeds after consuming a certain amount of data.\n\n### How It Works\n\n1. **Full Speed** - High-speed data up to your plan's FUP limit\n2. **Speed Reduction** - After reaching the limit, speeds are reduced\n3. **Reset** - Full speeds restored at the start of your next billing cycle\n\n### What Can You Do at Reduced Speeds?\n\n- Basic web browsing\n- Messaging and email\n- Social media (text and images)\n\n### What May Be Affected?\n\n- Video streaming quality\n- Large file downloads\n- Video calls`, es: `## Throttling Explicado\n\n### ¿Qué es el Throttling?\n\nEl throttling es la reducción intencional de la velocidad de internet después de consumir cierta cantidad de datos.\n\n### Cómo Funciona\n\n1. **Velocidad Completa** - Datos a alta velocidad hasta tu límite FUP\n2. **Reducción de Velocidad** - Después de alcanzar el límite\n3. **Restablecimiento** - Velocidades completas al inicio del siguiente ciclo\n\n### ¿Qué Puedes Hacer a Velocidades Reducidas?\n\n- Navegación web básica\n- Mensajería y correo electrónico\n- Redes sociales (texto e imágenes)` },
    status: "published", order: 12, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/12575376-what-is-throttling-or-low-speed-data", es: "https://support.oxio.com/es/articles/12575376-what-is-throttling-or-low-speed-data" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-37", slug: "compatible-devices-us", category: "Additional Information", categorySlug: "additional-info", categoryIcon: "info",
    title: { en: "Compatible Devices (US Only)", es: "Dispositivos Compatibles (Solo EE.UU.)" },
    summary: { en: "List of compatible devices for US network service", es: "Lista de dispositivos compatibles para servicio en EE.UU." },
    content: { en: `## Compatible Devices - US\n\n### Requirements\n\n- Device must be unlocked\n- Must support VoLTE (Voice over LTE)\n- Compatible with US network bands\n\n### How to Check\n\n1. **Check your IMEI** - Dial *#06# on your phone\n2. **Use our compatibility checker** - Enter your IMEI on our website\n3. **Contact support** - Our team can verify compatibility\n\n### Commonly Compatible Devices\n\n- iPhone 8 and newer\n- Samsung Galaxy S9 and newer\n- Google Pixel 3 and newer\n- Most flagship phones from 2019 onwards\n\n> If your device is not compatible, contact support for recommendations.`, es: `## Dispositivos Compatibles - EE.UU.\n\n### Requisitos\n\n- El dispositivo debe estar desbloqueado\n- Debe soportar VoLTE\n- Compatible con bandas de red de EE.UU.\n\n### Cómo Verificar\n\n1. **Verifica tu IMEI** - Marca *#06# en tu teléfono\n2. **Usa nuestro verificador de compatibilidad**\n3. **Contacta al soporte** - Nuestro equipo puede verificar\n\n### Dispositivos Comúnmente Compatibles\n\n- iPhone 8 y posteriores\n- Samsung Galaxy S9 y posteriores\n- Google Pixel 3 y posteriores` },
    status: "published", order: 13, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/13719408-compatible-devices-us-only", es: "https://support.oxio.com/es/articles/13719408-compatible-devices-us-only" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-38", slug: "what-is-esim", category: "Getting Started with eSIM", categorySlug: "esim", categoryIcon: "wifi",
    title: { en: "What is an eSIM?", es: "¿Qué es una eSIM?" },
    summary: { en: "Learn about embedded SIM technology and its benefits", es: "Aprende sobre la tecnología de SIM integrada y sus beneficios" },
    content: { en: `## What is an eSIM?\n\nAn eSIM (embedded Subscriber Identity Module) is a digital SIM card embedded directly into your device.\n\n### Key Benefits\n\n1. **Flexibility** - Easily switch between carriers without swapping SIM cards\n2. **Space Saving** - No physical SIM slot needed\n3. **Remote Provisioning** - Activate your plan without visiting a store\n4. **Enhanced Security** - Tamper-resistant hardware and encryption\n5. **Environmental Benefits** - Reduces plastic waste\n\n### How It Works\n\nWhen activating an eSIM, you receive a QR code from your carrier. Scan the QR code in your device settings to download and activate your eSIM profile.\n\n> Not all devices support eSIM technology. Check your device specifications.`, es: `## ¿Qué es una eSIM?\n\nUna eSIM (Módulo de Identidad del Suscriptor integrado) es una tarjeta SIM digital integrada directamente en tu dispositivo.\n\n### Beneficios Clave\n\n1. **Flexibilidad** - Cambia fácilmente entre operadores sin cambiar de SIM\n2. **Ahorro de Espacio** - No necesita ranura física\n3. **Aprovisionamiento Remoto** - Activa tu plan sin visitar una tienda\n4. **Seguridad Mejorada** - Hardware resistente a manipulación\n5. **Beneficios Ambientales** - Reduce residuos plásticos\n\n### Cómo Funciona\n\nAl activar una eSIM, recibes un código QR de tu operador. Escanea el código en la configuración de tu dispositivo.` },
    status: "published", order: 1, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9213603-what-is-an-esim", es: "https://support.oxio.com/es/articles/9213603-what-is-an-esim" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-39", slug: "esim-device-compatibility", category: "Getting Started with eSIM", categorySlug: "esim", categoryIcon: "wifi",
    title: { en: "Is My Device Compatible with eSIM?", es: "¿Es mi Dispositivo Compatible con eSIM?" },
    summary: { en: "Guide to mobile devices compatible with eSIM technology", es: "Guía de dispositivos móviles compatibles con tecnología eSIM" },
    content: { en: `## eSIM Compatibility\n\n### Compatible iPhones\n\n- iPhone XS, XS Max, XR and newer\n- iPhone SE (2nd generation) and newer\n\n### Compatible Android Devices\n\n- Samsung Galaxy S20 and newer\n- Samsung Galaxy Note 20 and newer\n- Samsung Galaxy Z Flip and Z Fold series\n- Google Pixel 3 and newer\n\n### How to Check\n\n1. **Settings** > **About Phone** > Look for "EID" number\n2. If your device shows an EID, it supports eSIM\n3. Contact your device manufacturer for confirmation\n\n> Carrier support for eSIM may vary by region and device model.`, es: `## Compatibilidad eSIM\n\n### iPhones Compatibles\n\n- iPhone XS, XS Max, XR y posteriores\n- iPhone SE (2da generación) y posteriores\n\n### Dispositivos Android Compatibles\n\n- Samsung Galaxy S20 y posteriores\n- Samsung Galaxy Note 20 y posteriores\n- Samsung Galaxy Z Flip y Z Fold\n- Google Pixel 3 y posteriores\n\n### Cómo Verificar\n\n1. **Configuración** > **Acerca del teléfono** > Busca el número "EID"\n2. Si tu dispositivo muestra un EID, soporta eSIM` },
    status: "published", order: 2, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9213624-is-my-device-compatible-with-esim-technology", es: "https://support.oxio.com/es/articles/9213624-is-my-device-compatible-with-esim-technology" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-40", slug: "qr-code-scanning-trouble", category: "Getting Started with eSIM", categorySlug: "esim", categoryIcon: "wifi",
    title: { en: "Trouble Scanning the QR Code for Activation", es: "Problemas al Escanear el Código QR de Activación" },
    summary: { en: "Solutions when you can't scan the eSIM activation QR code", es: "Soluciones cuando no puedes escanear el código QR de activación" },
    content: { en: `## QR Code Scanning Issues\n\n### Solutions\n\n1. **Ensure good lighting** - Scan in a well-lit area\n2. **Clean your camera lens** - A dirty lens can prevent scanning\n3. **Adjust distance** - Hold your phone 6-8 inches from the QR code\n4. **Try manual entry** - Most devices allow manual activation code entry\n5. **Use another device to display the QR code** - Increase brightness\n6. **Restart your camera** - Close and reopen the camera app\n\n### Manual Activation\n\n1. Go to **Settings** > **Cellular** > **Add eSIM**\n2. Select **Enter Details Manually**\n3. Enter the activation code provided by your carrier`, es: `## Problemas al Escanear Código QR\n\n### Soluciones\n\n1. **Asegura buena iluminación** - Escanea en un área bien iluminada\n2. **Limpia el lente de la cámara**\n3. **Ajusta la distancia** - Mantén el teléfono a 15-20 cm del código QR\n4. **Intenta la entrada manual** - La mayoría de dispositivos permiten ingreso manual\n5. **Usa otro dispositivo** para mostrar el código QR\n6. **Reinicia tu cámara**\n\n### Activación Manual\n\n1. Ve a **Configuración** > **Datos Celulares** > **Agregar eSIM**\n2. Selecciona **Ingresar Datos Manualmente**\n3. Ingresa el código de activación proporcionado por tu operador` },
    status: "published", order: 3, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9216722-i-m-having-trouble-scanning-the-qr-code-for-activation-what-should-i-do", es: "https://support.oxio.com/es/articles/9216722-i-m-having-trouble-scanning-the-qr-code-for-activation-what-should-i-do" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-41", slug: "multiple-esims-one-device", category: "Getting Started with eSIM", categorySlug: "esim", categoryIcon: "wifi",
    title: { en: "Can I Use Multiple eSIMs on One Device?", es: "¿Puedo Usar Múltiples eSIMs en un Dispositivo?" },
    summary: { en: "Understanding multiple eSIM profiles on a single device", es: "Entendiendo múltiples perfiles eSIM en un solo dispositivo" },
    content: { en: `## Multiple eSIMs\n\nMany modern devices support storing multiple eSIM profiles.\n\n### How It Works\n\n- Your device can store several eSIM profiles\n- Typically, only one eSIM can be active at a time\n- You can switch between profiles in your device settings\n\n### Common Scenarios\n\n1. **Travel** - Keep your home eSIM and add a local one\n2. **Work/Personal** - Separate your work and personal lines\n3. **Data/Voice** - Use different carriers for data and voice\n\n### Device Limits\n\n- iPhone: Up to 8 eSIM profiles stored, 1-2 active simultaneously\n- Android: Varies by manufacturer, typically 5+ profiles`, es: `## Múltiples eSIMs\n\nMuchos dispositivos modernos soportan almacenar múltiples perfiles eSIM.\n\n### Cómo Funciona\n\n- Tu dispositivo puede almacenar varios perfiles eSIM\n- Típicamente, solo una eSIM puede estar activa a la vez\n- Puedes cambiar entre perfiles en la configuración\n\n### Escenarios Comunes\n\n1. **Viaje** - Mantén tu eSIM de casa y agrega una local\n2. **Trabajo/Personal** - Separa tus líneas\n3. **Datos/Voz** - Usa diferentes operadores` },
    status: "published", order: 4, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9216749-can-i-use-multiple-esims-on-one-device", es: "https://support.oxio.com/es/articles/9216749-can-i-use-multiple-esims-on-one-device" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-42", slug: "esim-battery-drain", category: "Getting Started with eSIM", categorySlug: "esim", categoryIcon: "wifi",
    title: { en: "Battery Drain After eSIM Activation", es: "Consumo de Batería Después de Activar eSIM" },
    summary: { en: "Understanding battery behavior after activating an eSIM", es: "Entendiendo el comportamiento de batería después de activar una eSIM" },
    content: { en: `## eSIM Battery Drain\n\n### Is It Normal?\n\nA slight increase in battery usage is normal in the first 24-48 hours as your device:\n- Registers with the network\n- Downloads carrier settings\n- Optimizes network connections\n\n### If Battery Drain Persists\n\n1. **Check signal strength** - Poor signal causes higher consumption\n2. **Disable unused SIM** - If dual SIM, disable the one not in use\n3. **Update your device** - Ensure your OS is up to date\n4. **Reset network settings** - Can optimize connections\n5. **Restart your device** - A fresh start can resolve issues\n\n> If excessive drain continues beyond 48 hours, contact support.`, es: `## Consumo de Batería por eSIM\n\n### ¿Es Normal?\n\nUn ligero aumento en el uso de batería es normal en las primeras 24-48 horas.\n\n### Si el Consumo Persiste\n\n1. **Verifica la señal** - Mala señal causa mayor consumo\n2. **Desactiva SIM no usada** - Si tienes dual SIM, desactiva la que no uses\n3. **Actualiza tu dispositivo** - Asegúrate de tener el OS actualizado\n4. **Restablece ajustes de red** - Puede optimizar conexiones\n5. **Reinicia tu dispositivo**\n\n> Si el consumo excesivo continúa más de 48 horas, contacta al soporte.` },
    status: "published", order: 5, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9216771-i-ve-been-experiencing-battery-drain-since-activating-my-esim-is-this-normal", es: "https://support.oxio.com/es/articles/9216771-i-ve-been-experiencing-battery-drain-since-activating-my-esim-is-this-normal" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-43", slug: "lost-device-esim-protection", category: "Getting Started with eSIM", categorySlug: "esim", categoryIcon: "wifi",
    title: { en: "Lost Device with eSIM - Protect Your Account", es: "Dispositivo Perdido con eSIM - Protege tu Cuenta" },
    summary: { en: "Steps to protect your account if your eSIM device is lost", es: "Pasos para proteger tu cuenta si tu dispositivo con eSIM se pierde" },
    content: { en: `## Lost Device with eSIM\n\n### Immediate Actions\n\n1. **Contact customer support** - Request immediate line suspension\n2. **Use remote tracking** - Try to locate via Find My iPhone/Android\n3. **Remote wipe** - If you can't recover, remotely erase it\n4. **Change passwords** - Update passwords for linked accounts\n\n### After Securing Your Account\n\n1. **Request a new eSIM** for your replacement device\n2. **File a police report** if the device was stolen\n3. **Contact your insurance** if you have coverage\n\n### Prevention Tips\n\n- Always enable Find My iPhone/Android\n- Set a strong device passcode\n- Enable biometric authentication\n- Keep a record of your IMEI number`, es: `## Dispositivo Perdido con eSIM\n\n### Acciones Inmediatas\n\n1. **Contacta al soporte** - Solicita suspensión inmediata de la línea\n2. **Usa rastreo remoto** - Intenta localizar con Find My iPhone/Android\n3. **Borrado remoto** - Si no puedes recuperarlo, bórralo remotamente\n4. **Cambia contraseñas** - Actualiza las contraseñas vinculadas\n\n### Después de Asegurar tu Cuenta\n\n1. **Solicita una nueva eSIM** para tu dispositivo de reemplazo\n2. **Presenta un reporte policial** si fue robado\n3. **Contacta tu seguro** si tienes cobertura` },
    status: "published", order: 6, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9216788-i-lost-my-device-with-the-esim-installed-what-should-i-do-to-protect-my-account", es: "https://support.oxio.com/es/articles/9216788-i-lost-my-device-with-the-esim-installed-what-should-i-do-to-protect-my-account" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-44", slug: "deleted-esim-profile-recovery", category: "Getting Started with eSIM", categorySlug: "esim", categoryIcon: "wifi",
    title: { en: "Accidentally Deleted eSIM Profile - How to Recover", es: "Perfil eSIM Eliminado Accidentalmente - Cómo Recuperar" },
    summary: { en: "Steps to recover a deleted eSIM profile", es: "Pasos para recuperar un perfil eSIM eliminado" },
    content: { en: `## eSIM Profile Recovery\n\n### Recovery Steps\n\n1. **Contact customer support** - Request a new activation code\n2. **You'll receive a new QR code** via email\n3. **Scan the QR code** to re-download your profile\n4. **Your phone number and plan** will remain the same\n\n### Important Notes\n\n- Deleting an eSIM profile doesn't cancel your service\n- Your phone number remains associated with your account\n- You may need to verify your identity\n- The process is usually completed within minutes\n\n> To prevent accidental deletion, avoid modifying cellular settings unless necessary.`, es: `## Recuperación de Perfil eSIM\n\n### Pasos de Recuperación\n\n1. **Contacta al soporte** - Solicita un nuevo código de activación\n2. **Recibirás un nuevo código QR** por correo electrónico\n3. **Escanea el código QR** para re-descargar tu perfil\n4. **Tu número y plan** permanecerán iguales\n\n### Notas Importantes\n\n- Eliminar un perfil eSIM no cancela tu servicio\n- Tu número sigue asociado a tu cuenta\n- Puedes necesitar verificar tu identidad` },
    status: "published", order: 7, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/9217939-i-accidentally-deleted-my-esim-profile-how-can-i-recover-it", es: "https://support.oxio.com/es/articles/9217939-i-accidentally-deleted-my-esim-profile-how-can-i-recover-it" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-45", slug: "activate-android-esim", category: "Getting Started with eSIM", categorySlug: "esim", categoryIcon: "wifi",
    title: { en: "Activate Your Android eSIM", es: "Activa tu eSIM en Android" },
    summary: { en: "Quick guide to set up your new eSIM plan on Android", es: "Guía rápida para configurar tu nuevo plan eSIM en Android" },
    content: { en: `## Android eSIM Activation\n\n### Steps\n\n1. Go to **Settings** > **Network & Internet** > **SIM**\n2. Tap **Add** or **+** to add a new SIM\n3. Select **Download a SIM** or **Scan QR code**\n4. Scan the QR code provided by your carrier\n5. Wait for the download to complete\n6. Toggle the new eSIM on\n7. Set it as your default for calls, texts, and data if desired\n\n### After Activation\n\n- Your eSIM should connect automatically\n- Test by making a call or browsing the internet\n- If you have issues, toggle Airplane Mode on and off\n\n> Steps may vary depending on your Android device manufacturer and OS version.`, es: `## Activación de eSIM en Android\n\n### Pasos\n\n1. Ve a **Configuración** > **Red e Internet** > **SIM**\n2. Toca **Agregar** o **+** para añadir una nueva SIM\n3. Selecciona **Descargar una SIM** o **Escanear código QR**\n4. Escanea el código QR proporcionado por tu operador\n5. Espera a que se complete la descarga\n6. Activa la nueva eSIM\n7. Configúrala como predeterminada si lo deseas\n\n### Después de la Activación\n\n- Tu eSIM debería conectarse automáticamente\n- Prueba haciendo una llamada o navegando por internet\n- Si tienes problemas, activa y desactiva el Modo Avión` },
    status: "published", order: 8, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/11682795-activate-your-android-esim-in-a-few-quick-taps", es: "https://support.oxio.com/es/articles/11682795-activate-your-android-esim-in-a-few-quick-taps" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  },
  {
    id: "ha-46", slug: "activate-iphone-esim", category: "Getting Started with eSIM", categorySlug: "esim", categoryIcon: "wifi",
    title: { en: "Activate Your iPhone eSIM", es: "Activa tu eSIM en iPhone" },
    summary: { en: "Quick guide to set up your new eSIM plan on iPhone", es: "Guía rápida para configurar tu nuevo plan eSIM en iPhone" },
    content: { en: `## iPhone eSIM Activation\n\n### Steps\n\n1. Go to **Settings** > **Cellular**\n2. Tap **Add eSIM** or **Add Cellular Plan**\n3. Select **Use QR Code**\n4. Scan the QR code provided by your carrier\n5. Tap **Continue** when prompted\n6. Label your new plan (e.g., "Personal" or "Travel")\n7. Choose default settings for calls, texts, and data\n\n### After Activation\n\n- Your eSIM should connect automatically\n- Test by making a call or browsing the internet\n- You can switch between eSIM profiles in Settings > Cellular\n\n### If You Have Issues\n\n- Restart your iPhone\n- Toggle Airplane Mode on and off\n- Check for iOS updates\n\n> Compatible with iPhone XS, XR, and newer models.`, es: `## Activación de eSIM en iPhone\n\n### Pasos\n\n1. Ve a **Configuración** > **Datos Celulares**\n2. Toca **Agregar eSIM** o **Agregar Plan Celular**\n3. Selecciona **Usar Código QR**\n4. Escanea el código QR proporcionado por tu operador\n5. Toca **Continuar** cuando se te solicite\n6. Etiqueta tu nuevo plan (ej., "Personal" o "Viaje")\n7. Elige la configuración predeterminada para llamadas, textos y datos\n\n### Después de la Activación\n\n- Tu eSIM debería conectarse automáticamente\n- Prueba haciendo una llamada o navegando por internet\n\n### Si Tienes Problemas\n\n- Reinicia tu iPhone\n- Activa y desactiva el Modo Avión\n- Busca actualizaciones de iOS\n\n> Compatible con iPhone XS, XR y modelos posteriores.` },
    status: "published", order: 9, channel: "support_page",
    sourceUrl: { en: "https://support.oxio.com/en/articles/11683629-activate-your-iphone-esim-in-a-few-quick-taps", es: "https://support.oxio.com/es/articles/11683629-activate-your-iphone-esim-in-a-few-quick-taps" },
    updatedAt: "2025-01-15T00:00:00Z", createdAt: "2025-01-15T00:00:00Z"
  }
];
