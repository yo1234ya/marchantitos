import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import './AccesoAdmin.css';

type Props = {
    children: ReactNode;
};

export default function AccesoAdmin({ children }: Props) {
    const [sesion, setSesion] =
        useState<Session | null | undefined>(undefined);

    const [permiso, setPermiso] = useState<{
        usuarioId: string;
        autorizado: boolean;
        error: string;
    } | null>(null);

    const [correo, setCorreo] = useState('');
    const [contrasena, setContrasena] = useState('');
    const [mostrarContrasena, setMostrarContrasena] = useState(false);
    const [ocupado, setOcupado] = useState(false);
    const [error, setError] = useState('');

    const usuarioId = sesion?.user.id;

    // Detectar cambios en la sesión.
    useEffect(() => {
        const { data } = supabase.auth.onAuthStateChange(
            (_evento, nuevaSesion) => {
                setSesion(nuevaSesion);
            }
        );

        return () => data.subscription.unsubscribe();
    }, []);

    // Comprobar los permisos del usuario.
    useEffect(() => {
        if (!usuarioId) {
            setPermiso(null);
            return;
        }

        let cancelado = false;

        async function verificar() {
            const { data, error } = await supabase.rpc(
                'verificar_administrador'
            );

            if (!cancelado && usuarioId) {
                setPermiso({
                    usuarioId,
                    autorizado: !error && data === true,
                    error: error
                        ? 'No se pudieron verificar los permisos.'
                        : 'Esta cuenta no tiene permisos de administrador.'
                });
            }
        }

        void verificar();

        return () => {
            cancelado = true;
        };
    }, [usuarioId]);

    // Iniciar sesión.
    async function iniciarSesion(evento: FormEvent<HTMLFormElement>) {
        evento.preventDefault();
        setOcupado(true);
        setError('');

        try {
            const { error } = await supabase.auth.signInWithPassword({
                email: correo.trim(),
                password: contrasena
            });

            if (error) {
                setError('No se pudo iniciar sesión. Revisa tus credenciales.');
            }
        } catch {
            setError('Error de conexión con Supabase.');
        } finally {
            setContrasena('');
            setOcupado(false);
        }
    }

    // Cerrar sesión.
    async function cerrarSesion() {
        setOcupado(true);
        setError('');

        try {
            const { error } = await supabase.auth.signOut();

            if (error) {
                setError('No se pudo cerrar la sesión.');
            }
        } catch {
            setError('Error de conexión.');
        } finally {
            setOcupado(false);
        }
    }

    const verificando =
        sesion === undefined ||
        (!!usuarioId && permiso?.usuarioId !== usuarioId);

    const autorizado =
        !!usuarioId &&
        permiso?.usuarioId === usuarioId &&
        permiso.autorizado;

    // Mostrar el editor únicamente al administrador.
    if (autorizado) {
        return (
            <>
                {children}

                <div className="sesion-admin">
                    <button
                        onClick={cerrarSesion}
                        disabled={ocupado}
                    >
                        Cerrar sesión
                    </button>

                    {error && <p role="alert">{error}</p>}
                </div>
            </>
        );
    }

    return (
        <main className="acceso-admin">
            <section className="acceso-tarjeta">
                <div className="acceso-identidad">
                    <h1>Marchantitos</h1>
                    <p>Panel de administración</p>
                </div>

                {verificando ? (
                    <p role="status">Verificando acceso...</p>
                ) : sesion ? (
                    <>
                        <h2>Acceso restringido</h2>

                        <p role="alert">{permiso?.error}</p>

                        <button
                            onClick={cerrarSesion}
                            disabled={ocupado}
                        >
                            Cerrar sesión
                        </button>
                    </>
                ) : (
                    <form onSubmit={iniciarSesion}>
                        <h2>Iniciar sesión</h2>

                        <label htmlFor="correo-admin">
                            Correo electrónico
                        </label>

                        <input
                            id="correo-admin"
                            type="email"
                            autoComplete="email"
                            value={correo}
                            onChange={e => setCorreo(e.target.value)}
                            required
                        />

                        <label htmlFor="contrasena-admin">
                            Contraseña
                        </label>

                        <input
                            id="contrasena-admin"
                            type={mostrarContrasena ? 'text' : 'password'}
                            autoComplete="current-password"
                            value={contrasena}
                            onChange={e => setContrasena(e.target.value)}
                            required
                        />

                        <label className="acceso-mostrar">
                            <input
                                type="checkbox"
                                checked={mostrarContrasena}
                                onChange={e =>
                                    setMostrarContrasena(e.target.checked)
                                }
                            />
                            Mostrar contraseña
                        </label>

                        {error && (
                            <p className="acceso-error" role="alert">
                                {error}
                            </p>
                        )}

                        <button type="submit" disabled={ocupado}>
                            {ocupado
                                ? 'Iniciando sesión...'
                                : 'Iniciar sesión'}
                        </button>
                    </form>
                )}

                <p className="acceso-nota">
                    Acceso exclusivo para administradores
                </p>
            </section>
        </main>
    );
}