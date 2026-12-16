async function run() {
  const token = process.env.POC_TOKEN;
  if (!token) throw new Error('POC_TOKEN is missing');

  const response = await fetch('https://connect.iaijakarta.or.id/poc/drain', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: '{}',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Drain returned HTTP ${response.status}`);
  const { completed } = await response.json();
  if (!Number.isInteger(completed)) throw new Error('Invalid drain response');
  console.log(JSON.stringify({ completed }));
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
