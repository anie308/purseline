'use client';

export default function ErrorPage() {
  return (
    <div className="card p-5">
      <h1>This page could not load</h1>
      <p className="text-muted mt-1 text-sm">Check that the Purseline API is running, then try again.</p>
      <button className="btn btn-main mt-4" onClick={() => window.location.reload()}>Try again</button>
    </div>
  );
}
