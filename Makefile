.PHONY: run

# Start the app from source. Installs first if the packages are out of date.
run: node_modules/.package-lock.json
	npm run dev

node_modules/.package-lock.json: package-lock.json
	npm ci
	touch $@
