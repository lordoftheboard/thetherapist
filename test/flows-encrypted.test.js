// Dieselben Fachabläufe wie in flows.test.js, aber in einer Praxis mit
// eingeschalteter Verschlüsselung. Findet Stellen in der Speicherschicht,
// die sensible Spalten ohne Ver- oder Entschlüsselung lesen oder schreiben.
process.env.ENCRYPTED_FLOWS = '1';
await import('./flows.test.js');
