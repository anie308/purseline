import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="card p-5">
      <h1>Not found</h1>
      <p className="text-muted mt-1 text-sm">That link doesn't match anything in your account.</p>
      <Link className="btn btn-main mt-4" href="/">Go to overview</Link>
    </div>
  );
}
