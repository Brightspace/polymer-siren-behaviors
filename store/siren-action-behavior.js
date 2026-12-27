import SirenParse from 'siren-parser';
import './entity-store.js';
import './action-queue.js';

// import white not used directly is desirable
// to ensure it's in the bundle
import './whitelist-behavior.js';

window.D2L = window.D2L || {};
window.D2L.PolymerBehaviors = window.D2L.PolymerBehaviors || {};
window.D2L.PolymerBehaviors.Siren = window.D2L.PolymerBehaviors.Siren || {};

// Explicit values replace URL defaults by name. Keep repeated values from either source.
function mergeQueryFields(url, fields) {
	const names = new Set(fields.map(field => field.name));
	const defaults = [];
	url.searchParams.forEach((value, name) => {
		if (!names.has(name)) {
			defaults.push({ name, value });
		}
	});
	return defaults.concat(fields);
}

/*
* Behavior for processing siren actions
* @polymerBehavior
*/
D2L.PolymerBehaviors.Siren.SirenActionBehaviorImpl = {
	getSirenFields: function(action) {
		var fields = [];
		if (action.fields && action.fields.forEach) {
			action.fields.forEach(function(field) {
				if (field.value === undefined) {
					return;
				}
				// if the field is specified multiple times, assume it is intentional
				fields.push({ name: field.name, value: field.value });
			});
		}
		if (action.method === 'GET' || action.method === 'HEAD') {
			return mergeQueryFields(new URL(action.href, window.location.origin), fields);
		}
		return fields;
	},

	getEntityUrl: function(action, fields) {
		if (!action) {
			return null;
		}

		var url = new URL(action.href, window.location.origin);

		if (action.method === 'GET' || action.method === 'HEAD') {
			fields = fields ? mergeQueryFields(url, fields) : this.getSirenFields(action);
			var params = this._createURLSearchParams(fields);
			url = new URL(url.pathname + '?' + params.toString(), url.origin);
		}

		return url;
	},

	_createURLSearchParams: function(fields) {
		var sequence = [];
		for (var i = 0; i < fields.length; i++) {
			var field = fields[i];
			sequence.push([field.name, field.value]);
		}
		return new URLSearchParams(sequence);
	},

	_createFormData: function(fields) {
		var formData = new FormData();
		for (var i = 0; i < fields.length; i++) {
			formData.append(fields[i].name, fields[i].value);
		}
		return formData;
	},

	_appendHiddenFields: function(action, fields) {
		if (action.fields && action.fields.forEach) {
			action.fields.forEach(function(field) {
				if (field.type === 'hidden' && field.value !== undefined) {
					fields.push({ name: field.name, value:field.value });
				}
			});
		}
		return fields;
	},

	_fetch: function(href, opts) {
		var methodTypes = ['POST', 'PUT', 'DELETE', 'PATCH'];
		var sendSaveEvent = methodTypes.indexOf(opts.method) !== -1;
		var self = this;

		if (sendSaveEvent) {
			self.dispatchEvent(new CustomEvent('d2l-siren-entity-save-start', { bubbles: true, composed: true }));
		}
		return window.d2lfetch.fetch(href, opts)
			.then(function(resp) {
				if (sendSaveEvent && resp.ok) {
					self.dispatchEvent(new CustomEvent('d2l-siren-entity-save-end', { bubbles: true, composed: true }));
				}
				return resp;
			})
			.then(function(resp) {
				if (!resp.ok) {
					return resp.text().then(function(data) {
						return JSON.stringify(data);
					}).then(function(body) {
						throw {
							string: body,
							message: `${resp.status} response executing ${opts.method} on ${href}: ${body}`
						};
					});
				}
				var linkHeader = resp.headers ? resp.headers.get('Link') : null;
				var links;
				if (linkHeader) {
					links = window.D2L.Siren.EntityStore.parseLinkHeader(linkHeader);
				}
				if (resp.status === 204) {
					return {
						body: null,
						links: links
					};
				}
				return resp.json().then(function(body) {
					return {
						body: body,
						links: links
					};
				});
			})
			.catch(function(reason) {
				self.dispatchEvent(new CustomEvent('d2l-siren-entity-save-error', { detail:{ error: reason }, bubbles:true, composed:true }));
				throw reason;
			});
	},

	performSirenAction: function(action, fields, immediate) {
		var self = this;
		return window.D2L.Siren.EntityStore.getToken(this.token)
			.then(function(resolved) {
				var tokenValue = resolved.tokenValue;
				return !immediate ? window.D2L.Siren.ActionQueue.enqueue(function() {
					return self._performSirenAction(action, fields, tokenValue);
				}) : self._performSirenAction(action, fields, tokenValue);
			}.bind(this));
	},

	_performSirenAction: function(action, fields, tokenValue) {
		if (!action) {
			return Promise.reject(new Error('No action given'));
		}

		var headers = new Headers();
		tokenValue && headers.append('Authorization', 'Bearer ' + tokenValue);

		var url = this.getEntityUrl(action, fields);

		var body;

		if (fields) {
			fields = this._appendHiddenFields(action, fields);
		} else {
			fields = this.getSirenFields(action);
		}

		if (action.type.indexOf('json') !== -1) {
			var json = {};
			for (var i = 0; i < fields.length; i++) {
				var field = fields[i];
				json[field.name] = field.value;
			}
			headers.set('Content-Type', action.type);
			body = JSON.stringify(json);
		} else if (action.method !== 'GET' && action.method !== 'HEAD') {
			body = this._createFormData(fields);
		}

		var token = tokenValue;

		return this._fetch(url.href, {
			method: action.method,
			body: body,
			headers: headers
		})
			.then(function(result) {
				var linkRequests = [];
				if (result.links) {
					result.links.forEach(function(link) {
						linkRequests.push(window.D2L.Siren.EntityStore.fetch(link.href, token, true));
					});
				}
				var entity = SirenParse(result.body);
				return Promise.all(linkRequests).then(function() {
					return window.D2L.Siren.EntityStore.update(url.href, token, entity);
				});
			});
	}
};

/** @polymerBehavior */
D2L.PolymerBehaviors.Siren.SirenActionBehavior = [
	D2L.PolymerBehaviors.Siren.SirenActionBehaviorImpl
];
