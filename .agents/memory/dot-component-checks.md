---
name: Dot component checks
description: Running isolated UI interactions in Node with the installed tsx and jsdom
---
For ad hoc component checks from dot, provide window, document and navigator from jsdom before dynamically importing React DOM, and expose React on globalThis before rendering.
**Why:** Node 20 here lacks navigator, and standalone tsx can emit classic JSX even for components that run under Vite without importing React.
**How to apply:** Keep these globals confined to the test process; use simulated API responses for staff-only views.
