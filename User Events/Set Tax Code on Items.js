/**
 * @NApiVersion 2.1
 * @NScriptType UserEventScript
 * @NModuleScope SameAccount
 *
 * Sales Order - Default Line Tax Code from Warehouse
 *  - afterSubmit (Create only):
 *      1. Subsidiary must be in the script parameter custscript_fgx_tax_subs
 *         (comma-separated subsidiary internal ids, e.g. "3,7,12")
 *      2. Customer must have Taxable (taxable) = true
 *      3. Reads custrecord_fgx_pcg_fps_def_wh_tax from the header warehouse (Location record)
 *         and sets it on every item line's taxcode, overwriting what is there
 *  - The order is only re-saved when at least one line actually changed.
 *
 * Script parameter:
 *  - custscript_fgx_tax_subs (Free-Form Text) - subsidiary internal ids, comma-separated
 *
 * Deploy on: Sales Order
 */
define(['N/record', 'N/search', 'N/runtime', 'N/log'], (record, search, runtime, log) => {

    const PARAM_TAX_SUBS = 'custscript_fgx_tax_subs';

    const SUBLIST = 'item';

    const FIELDS = {
        SUBSIDIARY: 'subsidiary',
        ENTITY: 'entity',
        LOCATION: 'location',
        TAX_CODE: 'taxcode',
        CUSTOMER_TAXABLE: 'taxable',
        WH_DEFAULT_TAX: 'custrecord_fgx_pcg_fps_def_wh_tax'
    };

    // "3,7,12" or "3, 7, 12" -> ['3', '7', '12']
    const getTaxSubs = () => {
        const raw = runtime.getCurrentScript().getParameter({ name: PARAM_TAX_SUBS }) || '';
        return String(raw).split(',').map((s) => s.trim()).filter(Boolean);
    };

    const afterSubmit = (context) => {
        const { type, UserEventType } = context;
        if (type !== UserEventType.CREATE) return;

        const soId = context.newRecord.id;

        try {
            const taxSubs = getTaxSubs();
            if (!taxSubs.length) {
                log.debug({ title: 'No subsidiaries in parameter', details: `${PARAM_TAX_SUBS} is empty - nothing to do` });
                return;
            }

            // Header checks off newRecord first, so no load is spent on orders that don't qualify
            const newRec = context.newRecord;
            const subsidiary = String(newRec.getValue({ fieldId: FIELDS.SUBSIDIARY }) || '');
            if (!taxSubs.includes(subsidiary)) return;

            const customerId = newRec.getValue({ fieldId: FIELDS.ENTITY });
            if (!customerId || !isCustomerTaxable(customerId)) {
                log.debug({ title: `SO ${soId} - skipped`, details: `customer ${customerId || '(empty)'} is not taxable` });
                return;
            }

            const locationId = newRec.getValue({ fieldId: FIELDS.LOCATION });
            if (!locationId) {
                log.debug({ title: `SO ${soId} - skipped`, details: 'no warehouse on header' });
                return;
            }

            const taxCode = getWarehouseTaxCode(locationId);
            if (!taxCode) return;

            const so = record.load({ type: record.Type.SALES_ORDER, id: soId, isDynamic: false });
            const lineCount = so.getLineCount({ sublistId: SUBLIST });
            let changed = 0;

            for (let i = 0; i < lineCount; i++) {
                const current = so.getSublistValue({ sublistId: SUBLIST, fieldId: FIELDS.TAX_CODE, line: i });
                if (String(current || '') === String(taxCode)) continue;

                so.setSublistValue({ sublistId: SUBLIST, fieldId: FIELDS.TAX_CODE, line: i, value: taxCode });
                changed++;
            }

            if (!changed) {
                log.debug({ title: `SO ${soId} - no save needed`, details: `every line already had tax code ${taxCode}` });
                return;
            }

            const savedId = so.save({ enableSourcing: false, ignoreMandatoryFields: true });
            log.audit({ title: `SO ${savedId} - tax codes set`, details: `${changed} of ${lineCount} line(s) set to tax code ${taxCode} from warehouse ${locationId}` });
        } catch (e) {
            log.error({ title: `afterSubmit - SO ${soId} tax code defaulting failed`, details: `${e.name}: ${e.message} | ${e.stack || ''}` });
        }
    };

    /**
     * True when the customer is flagged Taxable.
     */
    const isCustomerTaxable = (customerId) => {
        try {
            const res = search.lookupFields({
                type: search.Type.CUSTOMER,
                id: customerId,
                columns: [FIELDS.CUSTOMER_TAXABLE]
            });
            return res[FIELDS.CUSTOMER_TAXABLE] === true || res[FIELDS.CUSTOMER_TAXABLE] === 'T';
        } catch (e) {
            log.error({ title: `Could not read Taxable on customer ${customerId}`, details: `${e.name}: ${e.message}` });
            return false;
        }
    };

    /**
     * Returns the default tax code id from the warehouse (Location) record, or null.
     */
    const getWarehouseTaxCode = (locationId) => {
        try {
            const res = search.lookupFields({
                type: search.Type.LOCATION,
                id: locationId,
                columns: [FIELDS.WH_DEFAULT_TAX]
            });
            const val = res[FIELDS.WH_DEFAULT_TAX];
            const taxCode = Array.isArray(val) ? (val[0] && val[0].value) : val; // select fields come back as [{ value, text }]

            if (!taxCode) log.debug({ title: `Warehouse ${locationId} - no default tax code`, details: `${FIELDS.WH_DEFAULT_TAX} is empty` });
            return taxCode || null;
        } catch (e) {
            log.error({ title: `Could not read warehouse ${locationId}`, details: `${e.name}: ${e.message}` });
            return null;
        }
    };

    return { afterSubmit };
});