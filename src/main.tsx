import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import AccesoAdmin from './components/AccesoAdmin';

const ruta = window.location.pathname.replace(/\/+$/, '') || '/';

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        {ruta === '/admin' ? (
            <AccesoAdmin>
                <App />
            </AccesoAdmin>
        ) : (
            <App />
        )}
    </React.StrictMode>
);