export default function DemoLogin(props: {
  onLogin: (credentials: { server: string; port: string; password: string }) => unknown;
}) {
  queueMicrotask(() =>
    props.onLogin({ server: 'console.example', port: '46980', password: 'preview-session' }),
  );
  return null;
}
