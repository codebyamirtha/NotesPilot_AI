// ================================================================
// server.js - NotesPilot AI backend entry point
// Run with:  npm install   then   npm start
// Server runs at http://localhost:5000
// ================================================================

const app = require("./app");

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`\n✅ NotesPilot AI server running at http://localhost:${PORT}`);
  console.log(`   Open http://localhost:${PORT} in your browser to use the app.\n`);
});
