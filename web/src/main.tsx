import { render } from 'preact';
import { App } from './App';
import { createApiClient } from './api/client';
import './styles/tokens.css';
import './styles/base.css';

const root = document.getElementById('app');
if (root) {
  render(<App api={createApiClient()} />, root);
}
