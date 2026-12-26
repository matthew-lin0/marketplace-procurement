import { DATA_DIR } from '../config.js';
import { DEAL_SERVER_PORT } from '../deal/config.js';
import { ApiClient } from '../extractor/client/apiClient.js';
import { IsolatedCliClient } from '../extractor/client/isolatedCliClient.js';
import { createApp } from './app.js';
import { loadImages } from './images.js';

/**
 *   npm start                    uses your signed-in Claude Code
 *   npm start -- --backend=api   uses ANTHROPIC_API_KEY instead
 */
const useApi = process.argv.includes('--backend=api');
const server = createApp({
  client: useApi ? new ApiClient() : new IsolatedCliClient(),
  dataDir: DATA_DIR,
  loadImages,
});

server.on('error', (err: NodeJS.ErrnoException) => {
  console.error(
    err.code === 'EADDRINUSE'
      ? `Port ${DEAL_SERVER_PORT} is in use. Deal Checker is probably already running.`
      : err.message,
  );
  process.exit(1);
});
server.listen(DEAL_SERVER_PORT, '127.0.0.1', () => {
  console.log(`Deal Checker is running on http://127.0.0.1:${DEAL_SERVER_PORT}`);
  console.log(`Using ${useApi ? 'the Anthropic API' : 'your Claude Code sign-in'}. Press Ctrl+C to stop.`);
  console.log('\nOpen a Facebook Marketplace listing and click "Check this deal".');
});
