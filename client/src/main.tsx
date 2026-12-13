import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/epilogue';
import '@fontsource-variable/karla';
import '@fontsource-variable/inconsolata';
import './styles/tokens.css';
import './App.css';
import { Root } from './Root';
import { registerOffline } from './local/offline';
import { UpdateNotice } from './local/UpdateNotice';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <UpdateNotice />
    <Root />
  </React.StrictMode>
);

registerOffline();
