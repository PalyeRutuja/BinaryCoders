export PATH="/c/PROGRA~1/nodejs:$PATH"

echo "Node location:"
command -v node

echo "Node version:"
node -v

echo "Exact version test:"
node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 22 ? 1 : 0)'
echo "Exit code: $?"

echo "Local benchmark runner:"
sed -n '1,100p' .local/run-benchmark.sh
