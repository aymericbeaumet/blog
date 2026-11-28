const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
if (canonical) location.replace(new URL(canonical.href).pathname + location.search + location.hash);
