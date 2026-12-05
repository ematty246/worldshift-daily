import { context, requestExpandedMode } from '@devvit/web/client';

const playButton = document.getElementById('play-button');
const greeting = document.getElementById('greeting');

playButton?.addEventListener('click', (event) => {
  // Opens the expanded "game" entrypoint declared in devvit.json.
  requestExpandedMode(event, 'game');
});

if (greeting && context.username) {
  greeting.textContent = `Welcome, u/${context.username}`;
  greeting.hidden = false;
}
