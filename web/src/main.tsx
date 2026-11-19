import { render } from 'preact';
import { App } from './App';
import { createApiClient } from './api/client';
import './styles/tokens.css';
import './styles/base.css';

const root = document.getElementById('app');
if (!root) {
  throw new Error('index.html has no #app element to render DeskReps into');
}
render(<App api={createApiClient()} />, root);
